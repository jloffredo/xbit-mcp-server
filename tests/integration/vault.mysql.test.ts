import { randomBytes } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseMasterKeyRing } from "../../src/vault/crypto.js";
import { VaultSchemaError } from "../../src/vault/errors.js";
import {
  createKeyVault,
  createMysqlVaultStore,
  VaultUnavailableError,
} from "../../src/vault/index.js";
import {
  applyMigrations,
  DEFAULT_MIGRATIONS_DIR,
} from "../../src/vault/migrations.js";
import { createVaultPool } from "../../src/vault/mysql-connect.js";
import type { AuditEvent } from "../../src/vault/store.js";
import { runVaultContract } from "../vault/vault-contract.js";
import { freshDatabase, testDbConfig } from "./db.js";

// The same contract the in-memory store passes (tests/vault/vault.memory.test.ts),
// run against real MySQL 8.4 over TLS. A separate "admin" pool inspects and
// tampers with rows directly; the store under test never sees it.

let admin: Pool;
beforeAll(() => {
  admin = createVaultPool(testDbConfig());
});
afterAll(async () => {
  await admin.end();
});

async function resetTables() {
  await admin.query("TRUNCATE TABLE vault_entries");
  await admin.query("TRUNCATE TABLE vault_audit_events");
}

async function sealedOf(dcmUserId: number) {
  const [rows] = await admin.query<RowDataPacket[]>(
    "SELECT key_ciphertext, key_iv, key_tag, master_key_id FROM vault_entries WHERE dcm_user_id = ?",
    [dcmUserId],
  );
  if (!rows[0]) throw new Error(`no row for user ${dcmUserId}`);
  return rows[0];
}

async function writeSealed(dcmUserId: number, s: RowDataPacket) {
  await admin.query(
    "UPDATE vault_entries SET key_ciphertext = ?, key_iv = ?, key_tag = ?, master_key_id = ? WHERE dcm_user_id = ?",
    [
      s["key_ciphertext"],
      s["key_iv"],
      s["key_tag"],
      s["master_key_id"],
      dcmUserId,
    ],
  );
}

runVaultContract("MySQL store", async () => {
  await resetTables();
  const store = await createMysqlVaultStore(testDbConfig());
  return {
    store,
    auditEvents: async () => {
      const [rows] = await admin.query<RowDataPacket[]>(
        "SELECT dcm_user_id, event, occurred_at FROM vault_audit_events ORDER BY id",
      );
      return rows.map((r) => ({
        dcmUserId: Number(r["dcm_user_id"]),
        event: r["event"] as AuditEvent,
        occurredAt: r["occurred_at"] as Date,
      }));
    },
    swapSealedKeys: async (a, b) => {
      const [sa, sb] = [await sealedOf(a), await sealedOf(b)];
      await writeSealed(a, sb);
      await writeSealed(b, sa);
    },
    corruptCiphertext: async (id) => {
      const s = await sealedOf(id);
      const ct = Buffer.from(s["key_ciphertext"] as Buffer);
      ct[0] = ct[0]! ^ 0x01;
      await writeSealed(id, { ...s, key_ciphertext: ct } as RowDataPacket);
    },
  };
});

describe("MySQL store specifics", () => {
  const masterKeys = parseMasterKeyRing(
    `1:${randomBytes(32).toString("base64")}`,
  );

  it("round-trips millisecond timestamps exactly, in UTC", async () => {
    await resetTables();
    const store = await createMysqlVaultStore(testDbConfig());
    const at = new Date("2026-03-29T01:59:59.123Z"); // a DST edge in many zones
    const vault = createKeyVault({
      store,
      masterKeys,
      inactivityDays: 180,
      now: () => at,
    });
    try {
      await vault.upsertKey(5, "k");
      const row = await store.findByUserId(5);
      expect(row?.createdAt.toISOString()).toBe("2026-03-29T01:59:59.123Z");
      const [raw] = await admin.query<RowDataPacket[]>(
        "SELECT DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s.%f') AS v FROM vault_entries WHERE dcm_user_id = 5",
      );
      expect(raw[0]?.["v"]).toBe("2026-03-29 01:59:59.123000");
    } finally {
      await vault.close();
    }
  });

  it("returns row ids as numbers", async () => {
    await resetTables();
    const store = await createMysqlVaultStore(testDbConfig());
    const vault = createKeyVault({ store, masterKeys, inactivityDays: 180 });
    try {
      await vault.upsertKey(6, "k");
      expect(typeof (await store.findByUserId(6))?.id).toBe("number");
    } finally {
      await vault.close();
    }
  });

  it("refuses to start on a database that has not been migrated", async () => {
    const db = await freshDatabase();
    try {
      await expect(createMysqlVaultStore(db.config)).rejects.toThrow(
        VaultSchemaError,
      );
    } finally {
      await db.drop();
    }
  });

  it("after close, every call fails as VaultUnavailableError", async () => {
    const store = await createMysqlVaultStore(testDbConfig());
    const vault = createKeyVault({ store, masterKeys, inactivityDays: 180 });
    await vault.close();
    await expect(vault.upsertKey(7, "k")).rejects.toThrow(
      VaultUnavailableError,
    );
    await expect(vault.status(7)).rejects.toThrow(VaultUnavailableError);
  });
});

describe("Amendment 1: stale pooled connections", () => {
  const masterKeys = parseMasterKeyRing(
    `1:${randomBytes(32).toString("base64")}`,
  );

  /** A migrated throwaway database, so the store's connections are the only ones on it. */
  async function isolated(opts: { maxIdleSeconds?: number } = {}) {
    const db = await freshDatabase();
    const watcher = await db.connect({ multipleStatements: true });
    await applyMigrations(watcher, DEFAULT_MIGRATIONS_DIR);
    const store = await createMysqlVaultStore({ ...db.config, ...opts });
    const vault = createKeyVault({ store, masterKeys, inactivityDays: 180 });
    /** Connection ids the store holds open on its database, watcher excluded. */
    const storeConnections = async () => {
      const [rows] = await watcher.query<RowDataPacket[]>(
        `SELECT ID AS id FROM information_schema.PROCESSLIST
          WHERE DB = DATABASE() AND ID <> CONNECTION_ID() ORDER BY ID`,
      );
      return rows.map((r) => Number(r["id"]));
    };
    return {
      vault,
      storeConnections,
      kill: async (id: number) => {
        await watcher.query("KILL CONNECTION ?", [id]);
      },
      done: async () => {
        await vault.close().catch(() => {});
        await watcher.end();
        await db.drop();
      },
    };
  }

  it("A13/A14: recovers after the server kills its pooled connection", async () => {
    const t = await isolated();
    try {
      const created = await t.vault.upsertKey(7, "key-one");
      if (created.status !== "created") throw new Error("expected created");
      const before = await t.storeConnections();
      expect(before).toHaveLength(1);
      await t.kill(before[0]!);

      await expect(t.vault.resolve(created.token)).resolves.toMatchObject({
        dcmUserId: 7,
        apiKey: "key-one",
      });
      await expect(t.vault.upsertKey(7, "key-two")).resolves.toMatchObject({
        status: "updated",
      });
      const after = await t.storeConnections();
      expect(after).toHaveLength(1);
      expect(after[0]).not.toBe(before[0]);
    } finally {
      await t.done();
    }
  });

  it("A13: an operation after the idle limit runs on a new connection", async () => {
    const t = await isolated({ maxIdleSeconds: 1 });
    try {
      await t.vault.status(7);
      const before = await t.storeConnections();
      expect(before).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 1_100));
      await t.vault.status(7);
      const after = await t.storeConnections();
      expect(after).toHaveLength(1);
      expect(after[0]).not.toBe(before[0]);
    } finally {
      await t.done();
    }
  });

  it("A13: an operation within the idle limit reuses the connection", async () => {
    const t = await isolated({ maxIdleSeconds: 60 });
    try {
      await t.vault.status(7);
      const before = await t.storeConnections();
      await t.vault.status(7);
      expect(await t.storeConnections()).toEqual(before);
    } finally {
      await t.done();
    }
  });
});
