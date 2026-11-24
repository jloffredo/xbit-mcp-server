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

  it("keeps the methods owned by Task 10 explicitly unimplemented", async () => {
    const store = await createMysqlVaultStore(testDbConfig());
    try {
      await expect(
        store.purgeInactive(new Date(), new Date(), 1),
      ).rejects.toThrow(/Task 10/);
    } finally {
      await store.close();
    }
  });
});
