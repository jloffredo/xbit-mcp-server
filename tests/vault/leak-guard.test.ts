import { randomBytes } from "node:crypto";
import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeFailure, runCli } from "../../src/vault/cli.js";
import { parseMasterKeyRing } from "../../src/vault/crypto.js";
import {
  createKeyVault,
  loadVaultConfig,
  loadVaultDbConfig,
  loadVaultPurgeConfig,
  purgeInactiveEntries,
  rekeyEntries,
  type KeyVault,
} from "../../src/vault/index.js";
import type { VaultStore } from "../../src/vault/store.js";
import { hashToken } from "../../src/vault/token.js";
import { MemoryVaultStore } from "./memory-store.js";

// Leak guard (SPEC-key-vault.md, "Testing Strategy"; Success Criterion 4).
// Every error path is driven with canary secrets. No canary may appear in an
// error's message, stack, String() or JSON, nor in anything written to the
// console while the test runs.
//
// Not covered, by design: `err.cause`. A VaultUnavailableError keeps the raw
// driver error there for debugging, and util.inspect(err) / console.error(err)
// print it. Callers must log err.message or err.name, never the error object.

const rand = () => randomBytes(8).toString("hex");
const CANARY_KEY = `canary-key-${rand()}`;
const CANARY_SQL = `canary-sql-${rand()}`;
const CANARY_PASSWORD = `canarypw${rand()}`;
const CANARY_MASTER = randomBytes(32).toString("base64");
const masterKeys = parseMasterKeyRing(`1:${CANARY_MASTER}`);

/** Filled in as tokens are issued, so later checks cover them too. */
const secrets: string[] = [
  CANARY_KEY,
  CANARY_SQL,
  CANARY_PASSWORD,
  CANARY_MASTER,
];

function rememberToken(token: string): string {
  const hash = hashToken(token);
  secrets.push(token, hash.toString("hex"), hash.toString("base64"));
  return token;
}

function expectClean(text: string) {
  for (const secret of secrets) expect(text).not.toContain(secret);
}

/** Assert the error leaks nothing, and return it for further checks. */
async function caught(call: () => unknown): Promise<Error> {
  let err: unknown;
  try {
    await call();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(Error);
  const e = err as Error;
  expectClean(e.message);
  expectClean(e.stack ?? "");
  expectClean(String(e));
  expectClean(JSON.stringify(e));
  return e;
}

// Capture everything written to the console or the standard streams.
let output: string[];
beforeEach(() => {
  output = [];
  const capture = (...args: unknown[]) => {
    output.push(format(...args)); // what the console would print
  };
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation(capture);
  }
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
      output.push(String(chunk));
      return true;
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  expectClean(output.join("\n"));
});

/** mysql2 errors carry the SQL and its parameters; this one carries canaries. */
function driverError(): Error {
  return Object.assign(
    new Error(
      `ER_PARSE_ERROR near '${CANARY_KEY}' token_hash=${CANARY_SQL} pw=${CANARY_PASSWORD}`,
    ),
    {
      code: "ER_PARSE_ERROR",
      sql: `INSERT INTO vault_entries VALUES ('${CANARY_KEY}', '${CANARY_SQL}')`,
      sqlMessage: `near '${CANARY_KEY}'`,
    },
  );
}

/** A store whose every method fails the way a database driver would. */
function failingStore(error: unknown): VaultStore {
  return new Proxy({} as VaultStore, {
    get: (_t, prop) =>
      prop === "close" ? async () => {} : async () => Promise.reject(error),
  });
}

function vaultOn(store: VaultStore): KeyVault {
  return createKeyVault({ store, masterKeys, inactivityDays: 180 });
}

describe("input errors never echo the rejected value", () => {
  const vault = vaultOn(new MemoryVaultStore());
  const tooLong = CANARY_KEY.repeat(200);

  it.each<[string, () => unknown]>([
    ["bad user id", () => vault.upsertKey(0, CANARY_KEY)],
    ["user id as text", () => vault.upsertKey(CANARY_KEY as never, "k")],
    ["key too long", () => vault.upsertKey(1, tooLong)],
    ["key not text", () => vault.upsertKey(1, { k: CANARY_KEY } as never)],
    ["reissue bad id", () => vault.reissueToken(CANARY_SQL as never)],
    ["revoke bad id", () => vault.revoke(-1)],
    ["status bad id", () => vault.status(CANARY_SQL as never)],
    [
      "bad inactivityDays",
      () =>
        createKeyVault({
          store: new MemoryVaultStore(),
          masterKeys,
          inactivityDays: CANARY_SQL as never,
        }),
    ],
    [
      "bad purge batch size",
      () =>
        purgeInactiveEntries({
          store: new MemoryVaultStore(),
          inactivityDays: 180,
          batchSize: CANARY_SQL as never,
        }),
    ],
    [
      "bad rekey batch size",
      () =>
        rekeyEntries({
          store: new MemoryVaultStore(),
          masterKeys,
          batchSize: -1,
        }),
    ],
  ])("%s", async (_name, call) => {
    expect((await caught(call)).name).toBe("VaultInputError");
  });

  it("a malformed token is just absent, and nothing is printed", async () => {
    await expect(vault.resolve(`xbv1_${CANARY_KEY}`)).resolves.toBeNull();
    await expect(vault.resolve(CANARY_SQL)).resolves.toBeNull();
    expect(output).toEqual([]);
  });
});

describe("integrity failures", () => {
  it("tampered ciphertext", async () => {
    const store = new MemoryVaultStore();
    const vault = vaultOn(store);
    const r = await vault.upsertKey(1, CANARY_KEY);
    if (r.status !== "created") throw new Error("unreachable");
    rememberToken(r.token);
    store.corruptCiphertext(1);
    const err = await caught(() => vault.resolve(r.token));
    expect(err.name).toBe("VaultIntegrityError");
  });

  it("entry sealed with a master key that is no longer in the ring", async () => {
    const store = new MemoryVaultStore();
    const r = await vaultOn(store).upsertKey(1, CANARY_KEY);
    if (r.status !== "created") throw new Error("unreachable");
    rememberToken(r.token);
    const otherRing = parseMasterKeyRing(
      `2:${randomBytes(32).toString("base64")}`,
    );
    const vault = createKeyVault({
      store,
      masterKeys: otherRing,
      inactivityDays: 180,
    });
    const err = await caught(() => vault.resolve(r.token));
    expect(err.name).toBe("VaultIntegrityError");
  });

  it("rekey counts an undecryptable entry without printing anything", async () => {
    const store = new MemoryVaultStore();
    const r = await vaultOn(store).upsertKey(1, CANARY_KEY);
    if (r.status === "created") rememberToken(r.token);
    store.corruptCiphertext(1);
    const ring = parseMasterKeyRing(
      `2:${randomBytes(32).toString("base64")},1:${CANARY_MASTER}`,
    );
    const result = await rekeyEntries({ store, masterKeys: ring });
    expect(result.undecryptable).toBe(1);
    expectClean(JSON.stringify(result));
  });
});

describe("store failures carrying canaries in message and sql", () => {
  // A real token, so resolve gets as far as the store.
  const token = rememberToken(`xbv1_${randomBytes(32).toString("base64url")}`);

  it.each<[string, (v: KeyVault) => unknown]>([
    ["upsertKey", (v) => v.upsertKey(1, CANARY_KEY)],
    ["resolve", (v) => v.resolve(token)],
    ["reissueToken", (v) => v.reissueToken(1)],
    ["revoke", (v) => v.revoke(1)],
    ["status", (v) => v.status(1)],
    ["ping", (v) => v.ping()],
  ])("%s", async (_name, call) => {
    for (const error of [driverError(), `thrown string ${CANARY_KEY}`]) {
      const err = await caught(() => call(vaultOn(failingStore(error))));
      expect(err.name).toBe("VaultUnavailableError");
      expect(err.cause).toBe(error); // kept for debugging, never printed
    }
  });

  it("purge and rekey", async () => {
    const store = failingStore(driverError());
    for (const call of [
      () => purgeInactiveEntries({ store, inactivityDays: 180 }),
      () => rekeyEntries({ store, masterKeys }),
    ]) {
      expect((await caught(call)).name).toBe("VaultUnavailableError");
    }
  });
});

describe("config errors", () => {
  const url = `mysql://vault:${CANARY_PASSWORD}@db.internal:3306/xbit`;

  it.each<[string, Record<string, string>]>([
    [
      "bad master keys, with a password in the URL",
      { VAULT_DB_URL: url, VAULT_MASTER_KEYS: `1:${CANARY_KEY}` },
    ],
    [
      "duplicate master key ids",
      {
        VAULT_DB_URL: url,
        VAULT_MASTER_KEYS: `1:${CANARY_MASTER},1:${CANARY_MASTER}`,
      },
    ],
    [
      "short master key",
      {
        VAULT_DB_URL: url,
        VAULT_MASTER_KEYS: `1:${CANARY_MASTER.slice(0, 20)}`,
      },
    ],
    [
      "query string in the URL",
      {
        VAULT_DB_URL: `${url}?password=${CANARY_SQL}`,
        VAULT_MASTER_KEYS: `1:${CANARY_MASTER}`,
      },
    ],
    [
      "bad TLS mode and pool size",
      {
        VAULT_DB_URL: url,
        VAULT_MASTER_KEYS: `1:${CANARY_MASTER}`,
        VAULT_DB_TLS: CANARY_SQL,
        VAULT_DB_POOL_SIZE: CANARY_SQL,
        VAULT_INACTIVITY_DAYS: CANARY_SQL,
      },
    ],
    [
      "URL that is not a URL",
      {
        VAULT_DB_URL: `${CANARY_PASSWORD}:${CANARY_SQL}`,
        VAULT_MASTER_KEYS: `1:${CANARY_MASTER}`,
      },
    ],
  ])("%s", async (_name, env) => {
    for (const load of [
      loadVaultConfig,
      loadVaultPurgeConfig,
      loadVaultDbConfig,
    ]) {
      try {
        load(env);
      } catch {
        // Some loaders ignore the bad field; the ones that throw must not leak.
      }
    }
    expect((await caught(() => loadVaultConfig(env))).name).toBe("ConfigError");
  });

  it("parseMasterKeyRing", async () => {
    for (const ring of [
      `1:${CANARY_KEY}`,
      `x:${CANARY_MASTER}`,
      CANARY_MASTER,
      `1:${CANARY_MASTER},2:${CANARY_KEY}`,
    ]) {
      await caught(() => parseMasterKeyRing(ring));
    }
  });

  it("a loaded config does not show the password or master keys when printed", () => {
    const config = loadVaultConfig({
      VAULT_DB_URL: url,
      VAULT_MASTER_KEYS: `1:${CANARY_MASTER}`,
    });
    console.log(config);
    console.log(JSON.stringify(config));
    console.log(String(config.db), String(config.masterKeys));
    expect(output.join("\n")).toContain("db.internal");
  });
});

describe("operator commands print only safe messages", () => {
  async function runAndWait(main: () => Promise<void>) {
    const previous = process.exitCode;
    runCli("vault:test", main);
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(process.exitCode).toBe(1);
    process.exitCode = previous;
  }

  it.each<[string, () => unknown]>([
    ["raw driver error", () => Promise.reject(driverError())],
    [
      "wrapped driver error",
      () => vaultOn(failingStore(driverError())).upsertKey(1, CANARY_KEY),
    ],
    ["thrown string", () => Promise.reject(`boom ${CANARY_KEY}`)],
    [
      "config error",
      () => loadVaultConfig({ VAULT_MASTER_KEYS: `1:${CANARY_KEY}` }),
    ],
  ])("%s", async (_name, fail) => {
    await runAndWait(async () => {
      await fail();
    });
    expect(output.join("\n")).toMatch(/vault:test failed|Invalid vault/);
  });

  it("describeFailure keeps only a well-formed driver code", () => {
    const odd = Object.assign(new Error("x"), { code: `E ${CANARY_KEY}` });
    expect(describeFailure("cmd", odd)).toBe("cmd failed");
    expect(describeFailure("cmd", driverError())).toBe(
      "cmd failed (ER_PARSE_ERROR)",
    );
  });
});
