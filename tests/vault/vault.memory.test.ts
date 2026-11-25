import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseMasterKeyRing } from "../../src/vault/crypto.js";
import {
  createKeyVault,
  VaultInputError,
  VaultIntegrityError,
  VaultUnavailableError,
} from "../../src/vault/index.js";
import type { VaultStore } from "../../src/vault/store.js";
import { MemoryVaultStore } from "./memory-store.js";
import { runVaultContract } from "./vault-contract.js";

runVaultContract("in-memory store", async () => {
  const store = new MemoryVaultStore();
  return {
    store,
    auditEvents: async () => store.auditEvents(),
    swapSealedKeys: async (a, b) => store.swapSealedKeys(a, b),
    corruptCiphertext: async (id) => store.corruptCiphertext(id),
  };
});

const masterKeys = parseMasterKeyRing(
  `1:${randomBytes(32).toString("base64")}`,
);
const TOKEN = `xbv1_${"A".repeat(43)}`;

/** A store whose every method fails the way a database driver would. */
function failingStore(error: unknown): VaultStore {
  return new Proxy({} as VaultStore, {
    get: (_t, prop) =>
      prop === "close" ? async () => {} : async () => Promise.reject(error),
  });
}

describe("createKeyVault: store failures", () => {
  // mysql2 errors carry the SQL and its parameters. None of that may surface.
  const driverError = Object.assign(
    new Error("ER_ACCESS_DENIED: SELECT … WHERE token_hash = 'CANARY'"),
    { sql: "SELECT * FROM vault_entries WHERE token_hash = 'CANARY'" },
  );

  it.each([
    [
      "upsertKey",
      (v: ReturnType<typeof createKeyVault>) => v.upsertKey(1, "k"),
    ],
    ["resolve", (v: ReturnType<typeof createKeyVault>) => v.resolve(TOKEN)],
    [
      "reissueToken",
      (v: ReturnType<typeof createKeyVault>) => v.reissueToken(1),
    ],
    ["revoke", (v: ReturnType<typeof createKeyVault>) => v.revoke(1)],
    ["status", (v: ReturnType<typeof createKeyVault>) => v.status(1)],
    ["ping", (v: ReturnType<typeof createKeyVault>) => v.ping()],
  ])("%s maps driver errors to VaultUnavailableError", async (_name, call) => {
    const vault = createKeyVault({
      store: failingStore(driverError),
      masterKeys,
      inactivityDays: 180,
    });
    const err = await call(vault).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VaultUnavailableError);
    expect((err as Error).message).toBe("Vault storage is unavailable");
    expect((err as Error).cause).toBe(driverError);
    expect(`${String(err)} ${(err as Error).stack}`).not.toContain("CANARY");
  });

  it("lets the vault's own error types through unchanged", async () => {
    const integrity = new VaultIntegrityError();
    const vault = createKeyVault({
      store: failingStore(integrity),
      masterKeys,
      inactivityDays: 180,
    });
    await expect(vault.resolve(TOKEN)).rejects.toBe(integrity);
  });
});

describe("createKeyVault: options", () => {
  it.each([0, -1, 1.5, 3651, Number.NaN])(
    "rejects inactivityDays %j",
    (inactivityDays) => {
      expect(() =>
        createKeyVault({
          store: new MemoryVaultStore(),
          masterKeys,
          inactivityDays,
        }),
      ).toThrow(VaultInputError);
    },
  );

  it("uses the real clock by default", async () => {
    const store = new MemoryVaultStore();
    const vault = createKeyVault({ store, masterKeys, inactivityDays: 180 });
    const before = Date.now();
    await vault.upsertKey(7, "k");
    const createdAt = (await store.findByUserId(7))!.createdAt.getTime();
    expect(createdAt).toBeGreaterThanOrEqual(before);
    expect(createdAt).toBeLessThanOrEqual(Date.now());
  });

  it("close() closes the store", async () => {
    const store = new MemoryVaultStore();
    const vault = createKeyVault({ store, masterKeys, inactivityDays: 180 });
    await vault.close();
    await expect(vault.upsertKey(1, "k")).rejects.toThrow(
      VaultUnavailableError,
    );
  });
});

describe("createKeyVault: losing an expiry race", () => {
  // The store's expireIfInactive re-checks inactivity atomically and may
  // decline because a concurrent change got there first. Simulate that.
  const DAY = 86_400_000;
  const T0 = new Date("2026-01-01T00:00:00.000Z");

  class RacingStore extends MemoryVaultStore {
    override async expireIfInactive(): Promise<boolean> {
      return false;
    }
  }

  function racingVault() {
    const store = new RacingStore();
    let clock = T0;
    const vault = createKeyVault({
      store,
      masterKeys,
      inactivityDays: 180,
      now: () => clock,
    });
    return {
      store,
      vault,
      setClock: (d: Date) => {
        clock = d;
      },
    };
  }

  it("resolve still returns null for the stale token", async () => {
    const { vault, setClock } = racingVault();
    const r = await vault.upsertKey(1, "k");
    if (r.status !== "created") throw new Error("unreachable");
    setClock(new Date(T0.getTime() + 200 * DAY));
    expect(await vault.resolve(r.token)).toBeNull();
  });

  it("revoke falls through and revokes the now-active entry", async () => {
    const { store, vault, setClock } = racingVault();
    await vault.upsertKey(1, "k");
    setClock(new Date(T0.getTime() + 200 * DAY));
    expect(await vault.revoke(1)).toBe(true);
    expect(await store.findByUserId(1)).toBeNull();
    expect(store.auditEvents().map((e) => e.event)).toEqual([
      "created",
      "revoked",
    ]);
  });
});
