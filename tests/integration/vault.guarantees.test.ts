import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import mysql, {
  type Connection,
  type Pool,
  type RowDataPacket,
} from "mysql2/promise";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
} from "vitest";
import { parseMasterKeyRing } from "../../src/vault/crypto.js";
import {
  createKeyVault,
  createMysqlVaultStore,
  VaultUnavailableError,
  type KeyVault,
} from "../../src/vault/index.js";
import { createVaultPool } from "../../src/vault/mysql-connect.js";
import { testDbConfig } from "./db.js";

// Guarantees the in-memory store cannot prove (tasks/todo.md, Task 9):
// real concurrency, real transaction rollback, and what actually lands on disk.

const DAY = 86_400_000;
const T0 = new Date("2026-01-01T00:00:00.000Z");
const masterKeys = parseMasterKeyRing(
  `1:${randomBytes(32).toString("base64")}`,
);

let admin: Pool;
let clock: Date;
let vault: KeyVault;

async function events(dcmUserId?: number): Promise<string[]> {
  const [rows] = await admin.query<RowDataPacket[]>(
    dcmUserId === undefined
      ? "SELECT event FROM vault_audit_events ORDER BY id"
      : "SELECT event FROM vault_audit_events WHERE dcm_user_id = ? ORDER BY id",
    dcmUserId === undefined ? [] : [dcmUserId],
  );
  return rows.map((r) => String(r["event"]));
}

async function entryCount(dcmUserId: number): Promise<number> {
  const [rows] = await admin.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS n FROM vault_entries WHERE dcm_user_id = ?",
    [dcmUserId],
  );
  return Number(rows[0]?.["n"]);
}

beforeAll(async () => {
  admin = createVaultPool(testDbConfig());
  // A pool big enough that 20 parallel calls really run in parallel.
  const store = await createMysqlVaultStore({
    ...testDbConfig(),
    poolSize: 25,
  });
  vault = createKeyVault({
    store,
    masterKeys,
    inactivityDays: 180,
    now: () => new Date(clock),
  });
});

afterAll(async () => {
  await vault.close();
  await admin.end();
});

beforeEach(async () => {
  clock = new Date(T0);
  await admin.query("TRUNCATE TABLE vault_entries");
  await admin.query("TRUNCATE TABLE vault_audit_events");
});

describe("A7: concurrent first registrations for the same user", () => {
  it.each([1, 2, 3, 4, 5])(
    "round %i: 20 parallel upserts → one entry, one token, 1 created + 19 key_replaced",
    async (round) => {
      const user = 1000 + round;
      const keys = Array.from({ length: 20 }, (_, i) => `key-${round}-${i}`);
      const results = await Promise.all(
        keys.map((k) => vault.upsertKey(user, k)),
      );

      const created = results.filter((r) => r.status === "created");
      expect(created).toHaveLength(1);
      expect(results.filter((r) => r.status === "updated")).toHaveLength(19);
      expect(await entryCount(user)).toBe(1);

      const audit = await events(user);
      expect(audit.filter((e) => e === "created")).toHaveLength(1);
      expect(audit.filter((e) => e === "key_replaced")).toHaveLength(19);
      expect(audit[0]).toBe("created");

      // The one token works, with whichever key was written last.
      const token = (created[0] as { token: string }).token;
      const resolved = await vault.resolve(token);
      expect(resolved?.dcmUserId).toBe(user);
      expect(keys).toContain(resolved?.apiKey);
    },
  );
});

describe("A10: a failure mid-transaction leaves no trace", () => {
  // Rejects audit inserts for one user, inside the store's real transaction.
  // Created as root: with binary logging on, CREATE TRIGGER needs more than
  // the vault user's privileges.
  const DOOMED = 666;
  let root: Connection;

  beforeAll(async () => {
    const url = new URL(inject("vaultTestRootUrl"));
    root = await mysql.createConnection({
      host: url.hostname,
      port: Number(url.port),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: testDbConfig().database,
      ssl: {
        ca: readFileSync(inject("vaultTestCaPath")),
        rejectUnauthorized: true,
      },
    });
  });

  afterAll(async () => {
    await root.query("DROP TRIGGER IF EXISTS vault_test_fail_audit");
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      await root.query(`DROP TRIGGER IF EXISTS vault_test_fail_entry_${op}`);
    }
    await root.end();
  });

  async function armTrigger() {
    await root.query("DROP TRIGGER IF EXISTS vault_test_fail_audit");
    await root.query(
      `CREATE TRIGGER vault_test_fail_audit BEFORE INSERT ON vault_audit_events
       FOR EACH ROW BEGIN
         IF NEW.dcm_user_id = ${DOOMED} THEN
           SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'forced audit failure';
         END IF;
       END`,
    );
  }

  async function disarmTrigger() {
    await root.query("DROP TRIGGER IF EXISTS vault_test_fail_audit");
  }

  async function snapshot() {
    const [entries] = await admin.query<RowDataPacket[]>(
      "SELECT * FROM vault_entries ORDER BY id",
    );
    return { entries, audit: await events() };
  }

  // The reverse failure: the entry change itself fails. No audit row may be
  // left behind (it would be if the audit were written first, outside the
  // transaction).
  async function armEntryTriggers() {
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      const row = op === "INSERT" ? "NEW" : "OLD";
      await root.query(`DROP TRIGGER IF EXISTS vault_test_fail_entry_${op}`);
      await root.query(
        `CREATE TRIGGER vault_test_fail_entry_${op} BEFORE ${op} ON vault_entries
         FOR EACH ROW BEGIN
           IF ${row}.dcm_user_id = ${DOOMED} THEN
             SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'forced entry failure';
           END IF;
         END`,
      );
    }
  }

  async function disarmEntryTriggers() {
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      await root.query(`DROP TRIGGER IF EXISTS vault_test_fail_entry_${op}`);
    }
  }

  it("a failed entry change leaves no audit event behind", async () => {
    const first = await vault.upsertKey(DOOMED, "original-key");
    if (first.status !== "created") throw new Error("unreachable");
    clock = new Date(T0.getTime() + DAY);
    await armEntryTriggers();
    try {
      for (const attempt of [
        () => vault.upsertKey(DOOMED, "replacement-key"),
        () => vault.reissueToken(DOOMED),
        () => vault.revoke(DOOMED),
      ]) {
        await expect(attempt()).rejects.toThrow(VaultUnavailableError);
      }
      expect(await events(DOOMED)).toEqual(["created"]);
    } finally {
      await disarmEntryTriggers();
    }
  });

  it("a failed create writes neither the entry nor the event", async () => {
    await armTrigger();
    try {
      await expect(vault.upsertKey(DOOMED, "k")).rejects.toThrow(
        VaultUnavailableError,
      );
      expect(await entryCount(DOOMED)).toBe(0);
      expect(await events()).toEqual([]);
    } finally {
      await disarmTrigger();
    }
  });

  it("failed key replacement, reissue and revoke change nothing", async () => {
    const first = await vault.upsertKey(DOOMED, "original-key");
    if (first.status !== "created") throw new Error("unreachable");
    clock = new Date(T0.getTime() + DAY);
    const before = await snapshot();

    await armTrigger();
    try {
      for (const attempt of [
        () => vault.upsertKey(DOOMED, "replacement-key"),
        () => vault.reissueToken(DOOMED),
        () => vault.revoke(DOOMED),
      ]) {
        await expect(attempt()).rejects.toThrow(VaultUnavailableError);
        expect(await snapshot()).toEqual(before);
      }
    } finally {
      await disarmTrigger();
    }
    // The original token and key still work.
    expect(await vault.resolve(first.token)).toEqual({
      dcmUserId: DOOMED,
      apiKey: "original-key",
    });
  });

  it("a failed expiry keeps the (inactive) entry and records nothing", async () => {
    const first = await vault.upsertKey(DOOMED, "k");
    if (first.status !== "created") throw new Error("unreachable");
    clock = new Date(T0.getTime() + 200 * DAY);
    await armTrigger();
    try {
      await expect(vault.resolve(first.token)).rejects.toThrow(
        VaultUnavailableError,
      );
      expect(await entryCount(DOOMED)).toBe(1);
      expect(await events()).toEqual(["created"]);
    } finally {
      await disarmTrigger();
    }
  });
});

describe("plaintext never reaches the database", () => {
  it("no key or token appears in either table after a full lifecycle", async () => {
    const secrets: string[] = [];
    const remember = (s: string) => (secrets.push(s), s);

    // Alice: create, replace key, reissue, revoke. Bob: create and keep.
    const a1 = await vault.upsertKey(
      1,
      remember(`alice-key-${randomBytes(8).toString("hex")}`),
    );
    if (a1.status !== "created") throw new Error("unreachable");
    remember(a1.token);
    await vault.upsertKey(
      1,
      remember(`alice-rotated-${randomBytes(8).toString("hex")}`),
    );
    remember((await vault.reissueToken(1))!);
    const b = await vault.upsertKey(
      2,
      remember(`bob-key-${randomBytes(8).toString("hex")}`),
    );
    if (b.status !== "created") throw new Error("unreachable");
    remember(b.token);
    await vault.resolve(b.token);
    await vault.revoke(1);

    const dump: Buffer[] = [];
    for (const table of ["vault_entries", "vault_audit_events"]) {
      const [rows] = await admin.query<RowDataPacket[]>(
        `SELECT * FROM ${table}`,
      );
      for (const row of rows) {
        for (const value of Object.values(row)) {
          dump.push(
            Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8"),
          );
        }
      }
    }
    const all = Buffer.concat(dump);
    const asText = all.toString("latin1");
    expect(dump.length).toBeGreaterThan(0);
    for (const secret of secrets) {
      expect(all.includes(Buffer.from(secret, "utf8"))).toBe(false);
      // Not stored in an encoded form either.
      for (const encoded of [
        Buffer.from(secret).toString("hex"),
        Buffer.from(secret).toString("base64"),
      ]) {
        expect(asText.includes(encoded)).toBe(false);
      }
    }
  });
});

describe("race: key replacement vs. expiry of an inactive entry", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    "round %i: exactly one expiry, old token dead, new entry intact",
    async (round) => {
      const user = 2000 + round;
      const first = await vault.upsertKey(user, "old-key");
      if (first.status !== "created") throw new Error("unreachable");
      clock = new Date(T0.getTime() + 200 * DAY);

      const [resolved, replaced] = await Promise.all([
        vault.resolve(first.token),
        vault.upsertKey(user, "new-key"),
      ]);

      expect(resolved).toBeNull();
      expect(replaced.status).toBe("created");
      if (replaced.status !== "created") throw new Error("unreachable");
      expect(replaced.token).not.toBe(first.token);
      expect(await entryCount(user)).toBe(1);
      expect(await events(user)).toEqual(["created", "expired", "created"]);
      expect(await vault.resolve(first.token)).toBeNull();
      expect(await vault.resolve(replaced.token)).toEqual({
        dcmUserId: user,
        apiKey: "new-key",
      });
    },
  );
});
