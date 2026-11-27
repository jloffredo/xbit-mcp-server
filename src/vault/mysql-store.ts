import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { DB_POOL_DEFAULTS, type VaultDbConfig } from "./config.js";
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
//
// Connections (Amendment 1, A13–A14): every operation takes its connection
// through #acquire, which throws away connections idle or alive for too long.
// The check runs on acquire, not on a timer, because a paused process (Cloud
// Run between requests) runs no timers. A connection that dies mid-operation
// is destroyed, and the operation is repeated once when that is safe.

const COLUMNS = `id, dcm_user_id, token_hash, key_ciphertext, key_iv, key_tag,
  master_key_id, created_at, key_updated_at, token_issued_at, last_used_at`;

/** InnoDB picks a deadlock victim; a concurrent first insert loses with a duplicate key. */
const RETRYABLE = new Set(["ER_LOCK_DEADLOCK", "ER_DUP_ENTRY"]);
const MAX_ATTEMPTS = 5;

/** A14: the connection itself is gone; the server never saw or finished the work. */
const CONNECTION_LOST = new Set([
  "PROTOCOL_CONNECTION_LOST",
  "ECONNRESET",
  "EPIPE",
  "ER_CLIENT_INTERACTION_TIMEOUT",
]);

const errorCode = (err: unknown): unknown => (err as { code?: unknown }).code;

function isConnectionLost(err: unknown): boolean {
  const code = errorCode(err);
  return typeof code === "string" && CONNECTION_LOST.has(code);
}

/** A connection mysql2 marks fatal can't be reused, whatever the code. */
function isFatal(err: unknown): boolean {
  return isConnectionLost(err) || (err as { fatal?: unknown }).fatal === true;
}

export interface MysqlStoreOptions {
  maxIdleMs?: number;
  maxLifetimeMs?: number;
  /** Tests only: the clock A13 measures idle time and age with. */
  now?: () => number;
}

interface Seen {
  firstSeen: number;
  released: number;
}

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class MysqlVaultStore implements VaultStore {
  readonly #pool: Pool;
  readonly #maxIdleMs: number;
  readonly #maxLifetimeMs: number;
  readonly #now: () => number;
  /** Keyed by the driver's own connection, which outlives each wrapper. */
  readonly #seen = new WeakMap<object, Seen>();

  /** @internal Use createMysqlVaultStore, which checks the schema first. */
  constructor(pool: Pool, opts: MysqlStoreOptions = {}) {
    this.#pool = pool;
    this.#maxIdleMs = opts.maxIdleMs ?? DB_POOL_DEFAULTS.maxIdleSeconds * 1000;
    this.#maxLifetimeMs =
      opts.maxLifetimeMs ?? DB_POOL_DEFAULTS.maxLifetimeSeconds * 1000;
    this.#now = opts.now ?? Date.now;
  }

  async findByTokenHash(tokenHash: Buffer): Promise<VaultRow | null> {
    const rows = await this.#select(
      `SELECT ${COLUMNS} FROM vault_entries WHERE token_hash = ?`,
      [tokenHash],
    );
    return rows[0] ? toRow(rows[0]) : null;
  }

  async findByUserId(dcmUserId: number): Promise<VaultRow | null> {
    const rows = await this.#select(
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

  async purgeInactive(
    inactiveBefore: Date,
    at: Date,
    limit: number,
  ): Promise<number> {
    // Find candidates without locking (a full scan, fine for a daily job on a
    // table with one row per user), then expire each one in its own
    // transaction with the same locked re-check as expireIfInactive.
    const rows = await this.#select(
      `SELECT id FROM vault_entries
        WHERE GREATEST(COALESCE(last_used_at, token_issued_at),
                       key_updated_at, token_issued_at) < ?
        ORDER BY id LIMIT ?`,
      [inactiveBefore, limit],
    );
    let expired = 0;
    for (const r of rows) {
      if (await this.expireIfInactive(Number(r["id"]), inactiveBefore, at)) {
        expired++;
      }
    }
    return expired;
  }

  async touch(id: number, at: Date, ifOlderThan: Date): Promise<void> {
    // Safe to repeat: the condition makes a second run a no-op.
    await this.#withConnection(
      (c) =>
        c.query(
          `UPDATE vault_entries SET last_used_at = ?
            WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)`,
          [at, id, ifOlderThan],
        ),
      { retry: true },
    );
  }

  async listNotEncryptedWith(
    masterKeyId: number,
    afterId: number,
    limit: number,
  ): Promise<VaultRow[]> {
    const rows = await this.#select(
      `SELECT ${COLUMNS} FROM vault_entries
        WHERE master_key_id <> ? AND id > ? ORDER BY id LIMIT ?`,
      [masterKeyId, afterId, limit],
    );
    return rows.map(toRow);
  }

  async reencrypt(
    id: number,
    from: SealedKey,
    to: SealedKey,
  ): Promise<boolean> {
    // A single UPDATE is atomic. The IV is unique per encryption, so matching
    // it proves the row still holds exactly the ciphertext we decrypted.
    // Not repeated on a lost connection (A14): if the first run applied, the
    // repeat would report a concurrent change that never happened.
    const [result] = await this.#withConnection(
      (c) =>
        c.query<ResultSetHeader>(
          `UPDATE vault_entries
              SET key_ciphertext = ?, key_iv = ?, key_tag = ?, master_key_id = ?
            WHERE id = ? AND master_key_id = ? AND key_iv = ?`,
          [...sealedValues(to), id, from.masterKeyId, from.iv],
        ),
      { retry: false },
    );
    return result.affectedRows === 1;
  }

  async ping(): Promise<void> {
    await this.#select("SELECT 1", []);
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }

  /** A read, repeated once on a lost connection (A14). */
  async #select(sql: string, values: unknown[]): Promise<RowDataPacket[]> {
    const [rows] = await this.#withConnection(
      (c) => c.query<RowDataPacket[]>(sql, values),
      { retry: true },
    );
    return rows;
  }

  /** One statement on one fresh-enough connection (A13, A14). */
  async #withConnection<T>(
    work: (c: PoolConnection) => Promise<T>,
    { retry }: { retry: boolean },
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const c = await this.#acquire();
      try {
        const result = await work(c);
        this.#release(c);
        return result;
      } catch (err) {
        if (!isFatal(err)) {
          this.#release(c);
          throw err;
        }
        this.#discard(c);
        if (!retry || attempt > 1 || !isConnectionLost(err)) throw err;
      }
    }
  }

  /**
   * Run `work` in a transaction on one pooled connection. Retries the whole
   * transaction when InnoDB reports a deadlock or a concurrent first insert
   * wins the race (duplicate key), with a short jittered backoff. A lost
   * connection is retried once, but only if COMMIT hadn't been sent (A14).
   */
  async #transaction<T>(work: (c: PoolConnection) => Promise<T>): Promise<T> {
    let lostRetried = false;
    for (let attempt = 1; ; attempt++) {
      const c = await this.#acquire();
      let commitSent = false;
      try {
        await c.beginTransaction();
        const result = await work(c);
        commitSent = true;
        await c.commit();
        this.#release(c);
        return result;
      } catch (err) {
        if (isFatal(err)) {
          // The server rolls back an unfinished transaction on disconnect.
          this.#discard(c);
          if (lostRetried || commitSent || !isConnectionLost(err)) throw err;
          lostRetried = true;
          continue;
        }
        await c.rollback().catch(() => {});
        this.#release(c);
        const code = errorCode(err);
        if (
          attempt >= MAX_ATTEMPTS ||
          typeof code !== "string" ||
          !RETRYABLE.has(code)
        ) {
          throw err;
        }
      }
      await sleep(5 * attempt + Math.random() * 10);
    }
  }

  /** A13: a pooled connection, never one idle or alive for too long. */
  async #acquire(): Promise<PoolConnection> {
    for (;;) {
      const c = await this.#pool.getConnection();
      const now = this.#now();
      const seen = this.#seen.get(c.connection);
      if (!seen) {
        this.#seen.set(c.connection, { firstSeen: now, released: now });
        return c;
      }
      if (
        now - seen.released <= this.#maxIdleMs &&
        now - seen.firstSeen <= this.#maxLifetimeMs
      ) {
        return c;
      }
      this.#discard(c);
    }
  }

  #release(c: PoolConnection): void {
    const seen = this.#seen.get(c.connection);
    if (seen) seen.released = this.#now();
    c.release();
  }

  /** Destroying also takes it out of the pool, so no one gets it again. */
  #discard(c: PoolConnection): void {
    this.#seen.delete(c.connection);
    c.destroy();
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
  opts: { migrationsDir?: string; now?: () => number } = {},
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
  return new MysqlVaultStore(pool, {
    maxIdleMs: (db.maxIdleSeconds ?? DB_POOL_DEFAULTS.maxIdleSeconds) * 1000,
    maxLifetimeMs:
      (db.maxLifetimeSeconds ?? DB_POOL_DEFAULTS.maxLifetimeSeconds) * 1000,
    ...(opts.now && { now: opts.now }),
  });
}
