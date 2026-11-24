import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import type { VaultDbConfig } from "./config.js";
import type { SealedKey } from "./crypto.js";
import { assertSchemaCurrent, DEFAULT_MIGRATIONS_DIR } from "./migrations.js";
import { createVaultPool } from "./mysql-connect.js";
import {
  isInactive,
  type AuditEvent,
  type NewVaultRow,
  type VaultRow,
  type VaultStore,
} from "./store.js";

// VaultStore on MySQL 8 / InnoDB (SPEC-key-vault.md, "Store layer").
//
// Every query is parameterized. Every method that changes data runs in one
// transaction together with its audit insert. Row locks (SELECT … FOR UPDATE)
// serialize changes to the same user. Driver errors are thrown as-is; the
// vault's guard() turns them into VaultUnavailableError.

const COLUMNS = `id, dcm_user_id, token_hash, key_ciphertext, key_iv, key_tag,
  master_key_id, created_at, key_updated_at, token_issued_at, last_used_at`;

/** InnoDB picks a deadlock victim; a concurrent first insert loses with a duplicate key. */
const RETRYABLE = new Set(["ER_LOCK_DEADLOCK", "ER_DUP_ENTRY"]);
const MAX_ATTEMPTS = 5;

function toRow(r: RowDataPacket): VaultRow {
  return {
    id: Number(r["id"]),
    dcmUserId: Number(r["dcm_user_id"]),
    tokenHash: r["token_hash"] as Buffer,
    sealed: {
      ciphertext: r["key_ciphertext"] as Buffer,
      iv: r["key_iv"] as Buffer,
      tag: r["key_tag"] as Buffer,
      masterKeyId: Number(r["master_key_id"]),
    },
    createdAt: r["created_at"] as Date,
    keyUpdatedAt: r["key_updated_at"] as Date,
    tokenIssuedAt: r["token_issued_at"] as Date,
    lastUsedAt: (r["last_used_at"] as Date | null) ?? null,
  };
}

function notYet(task: string): never {
  throw new Error(`mysql-store: implemented in ${task}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class MysqlVaultStore implements VaultStore {
  readonly #pool: Pool;

  /** @internal Use createMysqlVaultStore, which checks the schema first. */
  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async findByTokenHash(tokenHash: Buffer): Promise<VaultRow | null> {
    const [rows] = await this.#pool.query<RowDataPacket[]>(
      `SELECT ${COLUMNS} FROM vault_entries WHERE token_hash = ?`,
      [tokenHash],
    );
    return rows[0] ? toRow(rows[0]) : null;
  }

  async findByUserId(dcmUserId: number): Promise<VaultRow | null> {
    const [rows] = await this.#pool.query<RowDataPacket[]>(
      `SELECT ${COLUMNS} FROM vault_entries WHERE dcm_user_id = ?`,
      [dcmUserId],
    );
    return rows[0] ? toRow(rows[0]) : null;
  }

  async upsert(
    row: NewVaultRow,
    inactiveBefore: Date,
    at: Date,
  ): Promise<"created" | "updated"> {
    return this.#transaction(async (c) => {
      const existing = await lockUser(c, row.dcmUserId);
      if (existing && isInactive(existing, inactiveBefore)) {
        await c.query("DELETE FROM vault_entries WHERE id = ?", [existing.id]);
        await audit(c, row.dcmUserId, "expired", at);
      } else if (existing) {
        await c.query(
          `UPDATE vault_entries
              SET key_ciphertext = ?, key_iv = ?, key_tag = ?, master_key_id = ?,
                  key_updated_at = ?
            WHERE id = ?`,
          [...sealedValues(row.sealed), at, existing.id],
        );
        await audit(c, row.dcmUserId, "key_replaced", at);
        return "updated";
      }
      await c.query(
        `INSERT INTO vault_entries
           (dcm_user_id, token_hash, key_ciphertext, key_iv, key_tag, master_key_id,
            created_at, key_updated_at, token_issued_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [row.dcmUserId, row.tokenHash, ...sealedValues(row.sealed), at, at, at],
      );
      await audit(c, row.dcmUserId, "created", at);
      return "created";
    });
  }

  async replaceToken(
    dcmUserId: number,
    tokenHash: Buffer,
    inactiveBefore: Date,
    at: Date,
  ): Promise<boolean> {
    return this.#transaction(async (c) => {
      const existing = await lockUser(c, dcmUserId);
      if (!existing || isInactive(existing, inactiveBefore)) return false;
      await c.query(
        "UPDATE vault_entries SET token_hash = ?, token_issued_at = ? WHERE id = ?",
        [tokenHash, at, existing.id],
      );
      await audit(c, dcmUserId, "token_reissued", at);
      return true;
    });
  }

  async delete(dcmUserId: number, at: Date): Promise<boolean> {
    return this.#transaction(async (c) => {
      const [result] = await c.query<ResultSetHeader>(
        "DELETE FROM vault_entries WHERE dcm_user_id = ?",
        [dcmUserId],
      );
      if (result.affectedRows === 0) return false;
      await audit(c, dcmUserId, "revoked", at);
      return true;
    });
  }

  async expireIfInactive(
    id: number,
    inactiveBefore: Date,
    at: Date,
  ): Promise<boolean> {
    return this.#transaction(async (c) => {
      const [rows] = await c.query<RowDataPacket[]>(
        `SELECT ${COLUMNS} FROM vault_entries WHERE id = ? FOR UPDATE`,
        [id],
      );
      const existing = rows[0] ? toRow(rows[0]) : null;
      if (!existing || !isInactive(existing, inactiveBefore)) return false;
      await c.query("DELETE FROM vault_entries WHERE id = ?", [id]);
      await audit(c, existing.dcmUserId, "expired", at);
      return true;
    });
  }

  async purgeInactive(): Promise<number> {
    return notYet("Task 10");
  }

  async touch(id: number, at: Date, ifOlderThan: Date): Promise<void> {
    await this.#pool.query(
      `UPDATE vault_entries SET last_used_at = ?
        WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)`,
      [at, id, ifOlderThan],
    );
  }

  async listNotEncryptedWith(): Promise<VaultRow[]> {
    return notYet("Task 10");
  }

  async reencrypt(): Promise<boolean> {
    return notYet("Task 10");
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }

  /**
   * Run `work` in a transaction on one pooled connection. Retries the whole
   * transaction when InnoDB reports a deadlock or a concurrent first insert
   * wins the race (duplicate key), with a short jittered backoff.
   */
  async #transaction<T>(work: (c: PoolConnection) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const c = await this.#pool.getConnection();
      try {
        await c.beginTransaction();
        const result = await work(c);
        await c.commit();
        return result;
      } catch (err) {
        await c.rollback().catch(() => {});
        const code = (err as { code?: unknown }).code;
        if (
          attempt >= MAX_ATTEMPTS ||
          typeof code !== "string" ||
          !RETRYABLE.has(code)
        ) {
          throw err;
        }
      } finally {
        c.release();
      }
      await sleep(5 * attempt + Math.random() * 10);
    }
  }
}

async function lockUser(
  c: PoolConnection,
  dcmUserId: number,
): Promise<VaultRow | null> {
  const [rows] = await c.query<RowDataPacket[]>(
    `SELECT ${COLUMNS} FROM vault_entries WHERE dcm_user_id = ? FOR UPDATE`,
    [dcmUserId],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

function sealedValues(s: SealedKey): [Buffer, Buffer, Buffer, number] {
  return [s.ciphertext, s.iv, s.tag, s.masterKeyId];
}

async function audit(
  c: PoolConnection,
  dcmUserId: number,
  event: AuditEvent,
  at: Date,
): Promise<void> {
  await c.query(
    "INSERT INTO vault_audit_events (dcm_user_id, event, occurred_at) VALUES (?, ?, ?)",
    [dcmUserId, event, at],
  );
}

/**
 * Open the pool and refuse to start unless the schema is exactly current
 * (SPEC-key-vault.md, "Migrations"). The pool is closed again on failure.
 */
export async function createMysqlVaultStore(
  db: VaultDbConfig,
  opts: { migrationsDir?: string } = {},
): Promise<VaultStore> {
  const pool = createVaultPool(db);
  try {
    await assertSchemaCurrent(
      pool,
      opts.migrationsDir ?? DEFAULT_MIGRATIONS_DIR,
    );
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }
  return new MysqlVaultStore(pool);
}
