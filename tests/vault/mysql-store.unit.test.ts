import type { Pool } from "mysql2/promise";
import { describe, expect, it } from "vitest";
import { MysqlVaultStore } from "../../src/vault/mysql-store.js";

// SPEC-key-vault Amendment 1: connection handling, against a fake pool that
// implements only what the store calls. Real MySQL behavior (KILL, idle
// timeouts) is covered in tests/integration/vault.mysql.test.ts.

type Step = "begin" | "commit" | "rollback" | "query";

interface Failure {
  step: Step;
  /** Matches the SQL for "query"; ignored for the other steps. */
  sql?: RegExp;
  err: Error;
}

class FakeConn {
  /** Identity the store keys on, like mysql2's inner connection. */
  readonly connection = {};
  readonly log: string[] = [];
  destroyed = false;
  constructor(
    readonly id: number,
    private readonly pool: FakePool,
  ) {}

  #step(step: Step, sql = ""): void {
    this.log.push(step === "query" ? sql.trim().split(/\s+/)[0]! : step);
    const i = this.pool.failures.findIndex(
      (f) => f.step === step && (!f.sql || f.sql.test(sql)),
    );
    if (i >= 0) {
      const [f] = this.pool.failures.splice(i, 1);
      throw f!.err;
    }
  }

  async beginTransaction() {
    this.#step("begin");
  }
  async commit() {
    this.#step("commit");
  }
  async rollback() {
    this.#step("rollback");
  }
  async query(sql: string) {
    this.#step("query", sql);
    return /^\s*SELECT/i.test(sql) ? [[], []] : [{ affectedRows: 1 }, []];
  }
  release() {
    this.pool.free.push(this);
  }
  destroy() {
    this.destroyed = true;
    this.pool.free = this.pool.free.filter((c) => c !== this);
  }
}

class FakePool {
  free: FakeConn[] = [];
  readonly created: FakeConn[] = [];
  failures: Failure[] = [];
  async getConnection() {
    const reused = this.free.pop();
    if (reused) return reused;
    const c = new FakeConn(this.created.length + 1, this);
    this.created.push(c);
    return c;
  }
}

function lost(code: string): Error {
  return Object.assign(new Error(`lost: ${code}`), { code, fatal: true });
}

function setup(opts: { maxIdleMs?: number; maxLifetimeMs?: number } = {}) {
  const pool = new FakePool();
  let t = 1_000_000;
  const clock = {
    advance: (ms: number) => {
      t += ms;
    },
  };
  const store = new MysqlVaultStore(pool as unknown as Pool, {
    maxIdleMs: opts.maxIdleMs ?? 5_000,
    maxLifetimeMs: opts.maxLifetimeMs ?? 60_000,
    now: () => t,
  });
  return { pool, store, clock };
}

const HASH = Buffer.alloc(32, 7);
const AT = new Date("2026-11-27T12:00:00Z");
const ROW = {
  dcmUserId: 42,
  tokenHash: HASH,
  sealed: {
    ciphertext: Buffer.from("c"),
    iv: Buffer.alloc(12),
    tag: Buffer.alloc(16),
    masterKeyId: 1,
  },
};

describe("A13: no stale connection is used", () => {
  it("reuses a connection released within the idle limit", async () => {
    const { pool, store, clock } = setup();
    await store.ping();
    clock.advance(5_000);
    await store.ping();
    expect(pool.created).toHaveLength(1);
  });

  it("destroys a connection idle longer than the limit and takes a new one", async () => {
    const { pool, store, clock } = setup();
    await store.ping();
    clock.advance(5_001);
    await store.ping();
    expect(pool.created).toHaveLength(2);
    expect(pool.created[0]!.destroyed).toBe(true);
    expect(pool.created[0]!.log).toEqual(["SELECT"]);
    expect(pool.created[1]!.log).toEqual(["SELECT"]);
  });

  it("destroys a connection older than the lifetime limit, however busy", async () => {
    const { pool, store, clock } = setup({ maxLifetimeMs: 10_000 });
    for (let i = 0; i < 5; i++) {
      await store.ping();
      clock.advance(2_000);
    }
    expect(pool.created).toHaveLength(1);
    await store.ping(); // 10 s after first seen: still allowed
    clock.advance(1);
    await store.ping();
    expect(pool.created).toHaveLength(2);
    expect(pool.created[0]!.destroyed).toBe(true);
  });

  it("measures idle time from the last release, not the last acquire", async () => {
    const { pool, store, clock } = setup();
    pool.failures.push({
      step: "query",
      err: Object.assign(new Error("syntax"), { code: "ER_PARSE_ERROR" }),
    });
    await expect(store.ping()).rejects.toThrow("syntax");
    clock.advance(4_000);
    await store.ping();
    expect(pool.created).toHaveLength(1);
  });
});

describe("A14: one retry on a lost connection", () => {
  it.each([
    "PROTOCOL_CONNECTION_LOST",
    "ECONNRESET",
    "EPIPE",
    "ER_CLIENT_INTERACTION_TIMEOUT",
  ])("repeats a read once after %s, on a new connection", async (code) => {
    const { pool, store } = setup();
    pool.failures.push({ step: "query", err: lost(code) });
    await expect(store.findByTokenHash(HASH)).resolves.toBeNull();
    expect(pool.created).toHaveLength(2);
    expect(pool.created[0]!.destroyed).toBe(true);
    expect(pool.created[1]!.destroyed).toBe(false);
  });

  it.each([
    ["findByUserId", (s: MysqlVaultStore) => s.findByUserId(42)],
    [
      "listNotEncryptedWith",
      (s: MysqlVaultStore) => s.listNotEncryptedWith(2, 0, 10),
    ],
    ["purgeInactive", (s: MysqlVaultStore) => s.purgeInactive(AT, AT, 10)],
    ["ping", (s: MysqlVaultStore) => s.ping()],
    ["touch", (s: MysqlVaultStore) => s.touch(1, AT, AT)],
  ])("repeats %s once", async (_name, op) => {
    const { pool, store } = setup();
    pool.failures.push({ step: "query", err: lost("ECONNRESET") });
    await op(store);
    expect(pool.created).toHaveLength(2);
  });

  it("throws a second failure as it is", async () => {
    const { pool, store } = setup();
    const second = lost("ECONNRESET");
    pool.failures.push({ step: "query", err: lost("EPIPE") });
    pool.failures.push({ step: "query", err: second });
    await expect(store.findByTokenHash(HASH)).rejects.toBe(second);
    expect(pool.created.map((c) => c.destroyed)).toEqual([true, true]);
  });

  it("doesn't repeat a non-connection error, and keeps the connection", async () => {
    const { pool, store } = setup();
    const err = Object.assign(new Error("syntax"), { code: "ER_PARSE_ERROR" });
    pool.failures.push({ step: "query", err });
    await expect(store.findByTokenHash(HASH)).rejects.toBe(err);
    expect(pool.created).toHaveLength(1);
    expect(pool.created[0]!.destroyed).toBe(false);
    expect(pool.free).toHaveLength(1);
  });

  it("destroys a connection mysql2 marks fatal, but doesn't repeat other codes", async () => {
    const { pool, store } = setup();
    const err = Object.assign(new Error("handshake"), {
      code: "HANDSHAKE_NO_SSL_SUPPORT",
      fatal: true,
    });
    pool.failures.push({ step: "query", err });
    await expect(store.findByTokenHash(HASH)).rejects.toBe(err);
    expect(pool.created).toHaveLength(1);
    expect(pool.created[0]!.destroyed).toBe(true);
  });

  it("doesn't repeat reencrypt: a repeat could misreport a concurrent change", async () => {
    const { pool, store } = setup();
    const err = lost("ECONNRESET");
    pool.failures.push({ step: "query", sql: /^\s*UPDATE/, err });
    await expect(
      store.reencrypt(1, ROW.sealed, { ...ROW.sealed, masterKeyId: 2 }),
    ).rejects.toBe(err);
    expect(pool.created).toHaveLength(1);
  });

  it("repeats a transaction that lost its connection before COMMIT", async () => {
    const { pool, store } = setup();
    pool.failures.push({
      step: "query",
      sql: /FOR UPDATE/,
      err: lost("PROTOCOL_CONNECTION_LOST"),
    });
    await expect(store.upsert(ROW, AT, AT)).resolves.toBe("created");
    expect(pool.created).toHaveLength(2);
    expect(pool.created[0]!.log).toEqual(["begin", "SELECT"]);
    expect(pool.created[1]!.log).toEqual([
      "begin",
      "SELECT",
      "INSERT",
      "INSERT",
      "commit",
    ]);
  });

  it("repeats a transaction whose BEGIN hit a dead connection", async () => {
    const { pool, store } = setup();
    pool.failures.push({ step: "begin", err: lost("ECONNRESET") });
    await expect(store.delete(42, AT)).resolves.toBe(true);
    expect(pool.created).toHaveLength(2);
  });

  it("doesn't repeat a transaction that lost its connection during COMMIT", async () => {
    const { pool, store } = setup();
    const err = lost("ECONNRESET");
    pool.failures.push({ step: "commit", err });
    await expect(store.replaceToken(42, HASH, AT, AT)).rejects.toBe(err);
    expect(pool.created).toHaveLength(1);
    expect(pool.created[0]!.destroyed).toBe(true);
    expect(pool.created[0]!.log.filter((s) => s === "begin")).toHaveLength(1);
  });

  it("throws when the repeated transaction loses its connection too", async () => {
    const { pool, store } = setup();
    const second = lost("EPIPE");
    pool.failures.push({ step: "begin", err: lost("ECONNRESET") });
    pool.failures.push({ step: "begin", err: second });
    await expect(store.delete(42, AT)).rejects.toBe(second);
    expect(pool.created).toHaveLength(2);
  });

  it("still retries deadlocks on the same rules, releasing the connection", async () => {
    const { pool, store } = setup();
    pool.failures.push({
      step: "query",
      sql: /^\s*INSERT INTO vault_entries/,
      err: Object.assign(new Error("deadlock"), { code: "ER_LOCK_DEADLOCK" }),
    });
    await expect(store.upsert(ROW, AT, AT)).resolves.toBe("created");
    expect(pool.created).toHaveLength(1);
    expect(pool.created[0]!.log).toEqual([
      "begin",
      "SELECT",
      "INSERT",
      "rollback",
      "begin",
      "SELECT",
      "INSERT",
      "INSERT",
      "commit",
    ]);
  });
});
