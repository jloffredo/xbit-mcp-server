import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseMasterKeyRing } from "../../src/vault/crypto.js";
import {
  createKeyVault,
  VaultInputError,
  VaultIntegrityError,
  type KeyVault,
} from "../../src/vault/index.js";
import type { AuditRecord, VaultStore } from "../../src/vault/store.js";
import { hashToken, isWellFormedToken } from "../../src/vault/token.js";
import {
  purgeInactiveEntries,
  rekeyEntries,
} from "../../src/vault/maintenance.js";

// Behavior every VaultStore must support, written against the public KeyVault
// API (SPEC-key-vault.md, A1–A12). Run by vault.memory.test.ts (in-memory fake)
// and, from Task 8, by tests/integration/vault.mysql.test.ts (real MySQL).

/** A store plus direct access to its underlying data, for checks and tampering. */
export interface StoreHarness {
  store: VaultStore;
  auditEvents(): Promise<AuditRecord[]>;
  swapSealedKeys(dcmUserIdA: number, dcmUserIdB: number): Promise<void>;
  corruptCiphertext(dcmUserId: number): Promise<void>;
}

const T0 = new Date("2026-01-01T00:00:00.000Z");
const MINUTE = 60_000;
const ALICE = 101;
const BOB = 202;
const KEY_A = "dcm-key-alice-CANARY";
const KEY_B = "dcm-key-bob-CANARY";

/** Wraps a store and records every method called on it. */
function counting(store: VaultStore): { store: VaultStore; calls: string[] } {
  const calls: string[] = [];
  const proxy = new Proxy(store, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(String(prop));
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { store: proxy, calls };
}

export function runVaultContract(
  name: string,
  makeHarness: () => Promise<StoreHarness>,
) {
  describe(`KeyVault contract (${name})`, () => {
    let h: StoreHarness;
    let vault: KeyVault;
    let clock: Date;
    const masterKeys = parseMasterKeyRing(
      `1:${randomBytes(32).toString("base64")}`,
    );
    const advance = (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    };
    const events = async () =>
      (await h.auditEvents()).map((e) => [e.dcmUserId, e.event]);

    const build = (store: VaultStore) =>
      createKeyVault({
        store,
        masterKeys,
        inactivityDays: 180,
        now: () => new Date(clock),
      });

    beforeEach(async () => {
      clock = new Date(T0);
      h = await makeHarness();
      vault = build(h.store);
    });

    afterEach(async () => {
      // Undefined if setup failed: don't hide that error behind this one.
      await (vault as KeyVault | undefined)?.close();
      vault = undefined as unknown as KeyVault;
    });

    describe("A1: upsertKey creates an entry and returns its token once", () => {
      it("returns created + a well-formed token that resolves to the user", async () => {
        const result = await vault.upsertKey(ALICE, KEY_A);
        expect(result.status).toBe("created");
        if (result.status !== "created") throw new Error("unreachable");
        expect(isWellFormedToken(result.token)).toBe(true);
        expect(await vault.resolve(result.token)).toEqual({
          dcmUserId: ALICE,
          apiKey: KEY_A,
        });
        expect(await h.auditEvents()).toEqual([
          { dcmUserId: ALICE, event: "created", occurredAt: T0 },
        ]);
      });

      it("stores only the token hash and ciphertext", async () => {
        const result = await vault.upsertKey(ALICE, KEY_A);
        if (result.status !== "created") throw new Error("unreachable");
        const row = await h.store.findByUserId(ALICE);
        expect(row?.tokenHash.equals(hashToken(result.token))).toBe(true);
        const stored = Buffer.concat([
          row!.tokenHash,
          row!.sealed.ciphertext,
          row!.sealed.iv,
          row!.sealed.tag,
        ]);
        expect(stored.includes(Buffer.from(KEY_A))).toBe(false);
        expect(stored.includes(Buffer.from(result.token))).toBe(false);
        expect(row).toMatchObject({
          createdAt: T0,
          keyUpdatedAt: T0,
          tokenIssuedAt: T0,
          lastUsedAt: null,
        });
      });

      it("stores the key exactly as given (no trimming)", async () => {
        const key = "  spaced key\twith tab\n";
        const result = await vault.upsertKey(ALICE, key);
        if (result.status !== "created") throw new Error("unreachable");
        expect((await vault.resolve(result.token))?.apiKey).toBe(key);
      });
    });

    describe("A2: upsertKey on an existing entry replaces the key, keeps the URL", () => {
      it("returns updated with no token; the old token now yields the new key", async () => {
        const first = await vault.upsertKey(ALICE, KEY_A);
        if (first.status !== "created") throw new Error("unreachable");
        advance(MINUTE);

        const second = await vault.upsertKey(ALICE, "dcm-key-alice-ROTATED");
        expect(second).toEqual({ status: "updated" });
        expect(await vault.resolve(first.token)).toEqual({
          dcmUserId: ALICE,
          apiKey: "dcm-key-alice-ROTATED",
        });

        const row = await h.store.findByUserId(ALICE);
        expect(row?.tokenHash.equals(hashToken(first.token))).toBe(true);
        expect(row?.keyUpdatedAt).toEqual(new Date(T0.getTime() + MINUTE));
        expect(row?.tokenIssuedAt).toEqual(T0);
        expect(await events()).toEqual([
          [ALICE, "created"],
          [ALICE, "key_replaced"],
        ]);
      });
    });

    describe("user isolation", () => {
      it("each token resolves only to its own user's key", async () => {
        const a = await vault.upsertKey(ALICE, KEY_A);
        const b = await vault.upsertKey(BOB, KEY_B);
        if (a.status !== "created" || b.status !== "created") {
          throw new Error("unreachable");
        }
        expect(a.token).not.toBe(b.token);
        expect(await vault.resolve(a.token)).toEqual({
          dcmUserId: ALICE,
          apiKey: KEY_A,
        });
        expect(await vault.resolve(b.token)).toEqual({
          dcmUserId: BOB,
          apiKey: KEY_B,
        });
      });
    });

    describe("A5: resolve returns null for tokens it does not know", () => {
      it("returns null for an unknown well-formed token", async () => {
        await vault.upsertKey(ALICE, KEY_A);
        expect(await vault.resolve(`xbv1_${"A".repeat(43)}`)).toBeNull();
      });

      it("returns null for malformed tokens without touching the store", async () => {
        const spy = counting(h.store);
        const spied = build(spy.store);
        for (const bad of ["", "xbv1_", "nope", `xbv1_${"A".repeat(44)}`]) {
          expect(await spied.resolve(bad)).toBeNull();
        }
        expect(await spied.resolve(42 as unknown as string)).toBeNull();
        expect(spy.calls).toEqual([]);
      });
    });

    describe("A8: tampered ciphertext is an integrity error, never another user's key", () => {
      it("throws when two users' ciphertexts are swapped", async () => {
        const a = await vault.upsertKey(ALICE, KEY_A);
        const b = await vault.upsertKey(BOB, KEY_B);
        if (a.status !== "created" || b.status !== "created") {
          throw new Error("unreachable");
        }
        await h.swapSealedKeys(ALICE, BOB);
        await expect(vault.resolve(a.token)).rejects.toThrow(
          VaultIntegrityError,
        );
        await expect(vault.resolve(b.token)).rejects.toThrow(
          VaultIntegrityError,
        );
      });

      it("throws when one ciphertext byte changes, and does not mark it used", async () => {
        const a = await vault.upsertKey(ALICE, KEY_A);
        if (a.status !== "created") throw new Error("unreachable");
        await h.corruptCiphertext(ALICE);
        await expect(vault.resolve(a.token)).rejects.toThrow(
          VaultIntegrityError,
        );
        expect((await h.store.findByUserId(ALICE))?.lastUsedAt).toBeNull();
      });
    });

    describe("last_used_at", () => {
      it("is set on first use and refreshed at most every 5 minutes", async () => {
        const a = await vault.upsertKey(ALICE, KEY_A);
        if (a.status !== "created") throw new Error("unreachable");
        const lastUsed = async () =>
          (await h.store.findByUserId(ALICE))?.lastUsedAt?.getTime();

        await vault.resolve(a.token);
        expect(await lastUsed()).toBe(T0.getTime());

        advance(5 * MINUTE);
        await vault.resolve(a.token);
        expect(await lastUsed()).toBe(T0.getTime());

        advance(1);
        await vault.resolve(a.token);
        expect(await lastUsed()).toBe(T0.getTime() + 5 * MINUTE + 1);
      });

      it("resolving writes no audit event (A10)", async () => {
        const a = await vault.upsertKey(ALICE, KEY_A);
        if (a.status !== "created") throw new Error("unreachable");
        await vault.resolve(a.token);
        await vault.resolve(a.token);
        expect(await events()).toEqual([[ALICE, "created"]]);
      });
    });

    /** Create Alice's entry and return its token. */
    const createAlice = async (key = KEY_A) => {
      const r = await vault.upsertKey(ALICE, key);
      if (r.status !== "created") throw new Error("expected a new entry");
      return r.token;
    };

    describe("A3: reissueToken replaces the URL", () => {
      it("issues a new token and kills the old one immediately", async () => {
        const oldToken = await createAlice();
        advance(MINUTE);

        const newToken = await vault.reissueToken(ALICE);
        expect(newToken).not.toBeNull();
        expect(isWellFormedToken(newToken)).toBe(true);
        expect(newToken).not.toBe(oldToken);
        expect(await vault.resolve(oldToken)).toBeNull();
        expect(await vault.resolve(newToken!)).toEqual({
          dcmUserId: ALICE,
          apiKey: KEY_A,
        });

        const row = await h.store.findByUserId(ALICE);
        expect(row?.tokenHash.equals(hashToken(newToken!))).toBe(true);
        expect(row?.tokenIssuedAt).toEqual(new Date(T0.getTime() + MINUTE));
        expect(row?.keyUpdatedAt).toEqual(T0);
        expect(row?.createdAt).toEqual(T0);
        expect(await events()).toEqual([
          [ALICE, "created"],
          [ALICE, "token_reissued"],
        ]);
      });

      it("returns null and records nothing for a user with no entry", async () => {
        expect(await vault.reissueToken(ALICE)).toBeNull();
        expect(await h.auditEvents()).toEqual([]);
      });

      it("leaves other users' tokens alone", async () => {
        await createAlice();
        const b = await vault.upsertKey(BOB, KEY_B);
        if (b.status !== "created") throw new Error("unreachable");
        await vault.reissueToken(ALICE);
        expect(await vault.resolve(b.token)).toEqual({
          dcmUserId: BOB,
          apiKey: KEY_B,
        });
      });
    });

    describe("A4: revoke deletes everything", () => {
      it("deletes the entry and its ciphertext; the token stops resolving", async () => {
        const token = await createAlice();
        advance(MINUTE);

        expect(await vault.revoke(ALICE)).toBe(true);
        expect(await vault.resolve(token)).toBeNull();
        expect(await h.store.findByUserId(ALICE)).toBeNull();
        expect(await h.store.findByTokenHash(hashToken(token))).toBeNull();
        expect(await h.auditEvents()).toEqual([
          { dcmUserId: ALICE, event: "created", occurredAt: T0 },
          {
            dcmUserId: ALICE,
            event: "revoked",
            occurredAt: new Date(T0.getTime() + MINUTE),
          },
        ]);
      });

      it("returns false and records nothing the second time", async () => {
        await createAlice();
        await vault.revoke(ALICE);
        expect(await vault.revoke(ALICE)).toBe(false);
        expect(await events()).toEqual([
          [ALICE, "created"],
          [ALICE, "revoked"],
        ]);
      });

      it("a later upsertKey starts over with a new token", async () => {
        const oldToken = await createAlice();
        await vault.revoke(ALICE);
        const again = await vault.upsertKey(ALICE, KEY_A);
        expect(again.status).toBe("created");
        if (again.status !== "created") throw new Error("unreachable");
        expect(again.token).not.toBe(oldToken);
        expect(await vault.resolve(oldToken)).toBeNull();
      });

      it("leaves other users alone", async () => {
        await createAlice();
        const b = await vault.upsertKey(BOB, KEY_B);
        if (b.status !== "created") throw new Error("unreachable");
        await vault.revoke(ALICE);
        expect((await vault.resolve(b.token))?.dcmUserId).toBe(BOB);
      });
    });

    describe("A6: status reports timestamps only", () => {
      const DAY = 86_400_000;

      it("returns exactly the five timestamps", async () => {
        const token = await createAlice();
        advance(MINUTE);
        await vault.resolve(token);

        const status = await vault.status(ALICE);
        expect(status).toEqual({
          createdAt: T0,
          keyUpdatedAt: T0,
          tokenIssuedAt: T0,
          lastUsedAt: new Date(T0.getTime() + MINUTE),
          expiresAt: new Date(T0.getTime() + MINUTE + 180 * DAY),
        });
        expect(Object.keys(status!).sort()).toEqual([
          "createdAt",
          "expiresAt",
          "keyUpdatedAt",
          "lastUsedAt",
          "tokenIssuedAt",
        ]);
        const json = JSON.stringify(status);
        const row = await h.store.findByUserId(ALICE);
        for (const secret of [
          KEY_A,
          token,
          row!.tokenHash.toString("hex"),
          row!.tokenHash.toString("base64"),
        ]) {
          expect(json).not.toContain(secret);
        }
      });

      it("expiresAt follows the latest activity", async () => {
        await createAlice();
        expect((await vault.status(ALICE))?.expiresAt).toEqual(
          new Date(T0.getTime() + 180 * DAY),
        );
        advance(10 * DAY);
        await vault.upsertKey(ALICE, "rotated");
        expect((await vault.status(ALICE))?.expiresAt).toEqual(
          new Date(T0.getTime() + 190 * DAY),
        );
        advance(10 * DAY);
        await vault.reissueToken(ALICE);
        expect((await vault.status(ALICE))?.expiresAt).toEqual(
          new Date(T0.getTime() + 200 * DAY),
        );
      });

      it("is null for a user with no entry, and writes nothing", async () => {
        expect(await vault.status(ALICE)).toBeNull();
        await createAlice();
        await vault.status(ALICE);
        expect(await events()).toEqual([[ALICE, "created"]]);
      });
    });

    describe("A11: entries expire after 180 days without activity", () => {
      const DAY = 86_400_000;
      const at = (ms: number) => {
        clock = new Date(T0.getTime() + ms);
      };

      it("still resolves at 180 days (inclusive)", async () => {
        const token = await createAlice();
        at(180 * DAY);
        expect(await vault.resolve(token)).toEqual({
          dcmUserId: ALICE,
          apiKey: KEY_A,
        });
      });

      it("one millisecond later: null, the entry is deleted, `expired` is recorded", async () => {
        const token = await createAlice();
        at(180 * DAY + 1);
        expect(await vault.resolve(token)).toBeNull();
        expect(await h.store.findByUserId(ALICE)).toBeNull();
        expect(await h.auditEvents()).toEqual([
          { dcmUserId: ALICE, event: "created", occurredAt: T0 },
          {
            dcmUserId: ALICE,
            event: "expired",
            occurredAt: new Date(T0.getTime() + 180 * DAY + 1),
          },
        ]);
        // Asking again changes nothing.
        expect(await vault.resolve(token)).toBeNull();
        expect(await events()).toEqual([
          [ALICE, "created"],
          [ALICE, "expired"],
        ]);
      });

      it("expires one user without touching another", async () => {
        const a = await createAlice();
        at(100 * DAY);
        const b = await vault.upsertKey(BOB, KEY_B);
        if (b.status !== "created") throw new Error("unreachable");
        at(181 * DAY);
        expect(await vault.resolve(a)).toBeNull();
        expect(await vault.resolve(b.token)).toEqual({
          dcmUserId: BOB,
          apiKey: KEY_B,
        });
      });

      it.each([
        [
          "using the URL",
          async (token: string) => void (await vault.resolve(token)),
        ],
        [
          "replacing the key",
          async () => void (await vault.upsertKey(ALICE, "rotated")),
        ],
      ])("%s restarts the clock", async (_label, act) => {
        const token = await createAlice();
        at(100 * DAY);
        await act(token);
        at(279 * DAY); // 179 days after the activity
        expect((await vault.resolve(token))?.dcmUserId).toBe(ALICE);
      });

      it("reissuing the token restarts the clock", async () => {
        await createAlice();
        at(100 * DAY);
        const token = await vault.reissueToken(ALICE);
        at(279 * DAY);
        expect((await vault.resolve(token!))?.dcmUserId).toBe(ALICE);
      });

      it("the clock runs from the activity, not from creation", async () => {
        const token = await createAlice();
        at(100 * DAY);
        await vault.resolve(token);
        at(280 * DAY + 1); // 180 days + 1 ms after the last use
        expect(await vault.resolve(token)).toBeNull();
      });

      it("upsertKey on an expired entry starts over with a new token", async () => {
        const oldToken = await createAlice();
        at(200 * DAY);
        const again = await vault.upsertKey(ALICE, "fresh-key");
        expect(again.status).toBe("created");
        if (again.status !== "created") throw new Error("unreachable");
        expect(again.token).not.toBe(oldToken);
        expect(await vault.resolve(oldToken)).toBeNull();
        expect(await vault.resolve(again.token)).toEqual({
          dcmUserId: ALICE,
          apiKey: "fresh-key",
        });
        expect(await events()).toEqual([
          [ALICE, "created"],
          [ALICE, "expired"],
          [ALICE, "created"],
        ]);
      });

      it("reissueToken on an expired entry returns null and records nothing", async () => {
        const token = await createAlice();
        at(200 * DAY);
        expect(await vault.reissueToken(ALICE)).toBeNull();
        expect(await vault.resolve(token)).toBeNull();
        expect(await events()).toEqual([
          [ALICE, "created"],
          [ALICE, "expired"], // from the resolve, not the reissue
        ]);
      });

      it("status on an expired entry returns null and writes nothing", async () => {
        await createAlice();
        at(200 * DAY);
        expect(await vault.status(ALICE)).toBeNull();
        expect(await events()).toEqual([[ALICE, "created"]]);
      });

      it("revoke on an expired entry deletes it as `expired` and returns false", async () => {
        const token = await createAlice();
        at(200 * DAY);
        expect(await vault.revoke(ALICE)).toBe(false);
        expect(await h.store.findByUserId(ALICE)).toBeNull();
        expect(await vault.resolve(token)).toBeNull();
        expect(await events()).toEqual([
          [ALICE, "created"],
          [ALICE, "expired"],
        ]);
      });

      it("honors a custom inactivityDays", async () => {
        const short = createKeyVault({
          store: h.store,
          masterKeys,
          inactivityDays: 1,
          now: () => new Date(clock),
        });
        const r = await short.upsertKey(ALICE, KEY_A);
        if (r.status !== "created") throw new Error("unreachable");
        expect((await short.status(ALICE))?.expiresAt).toEqual(
          new Date(T0.getTime() + DAY),
        );
        at(DAY + 1);
        expect(await short.resolve(r.token)).toBeNull();
      });
    });

    // The vault normally checks before calling these, so their "nothing to do"
    // paths only run when a concurrent request got there first. They are store
    // guarantees, so test them on the store directly.
    describe("store no-op paths (reached only in races)", () => {
      const DAY = 86_400_000;
      const later = (ms: number) => new Date(T0.getTime() + ms);

      it("delete of a missing entry returns false and audits nothing", async () => {
        expect(await h.store.delete(ALICE, later(1))).toBe(false);
        expect(await h.auditEvents()).toEqual([]);
      });

      it("expireIfInactive leaves an active entry alone", async () => {
        await createAlice();
        const row = await h.store.findByUserId(ALICE);
        // Cutoff before the entry's activity: it is not inactive.
        expect(
          await h.store.expireIfInactive(row!.id, later(-1), later(DAY)),
        ).toBe(false);
        expect(await h.store.findByUserId(ALICE)).not.toBeNull();
        expect(await events()).toEqual([[ALICE, "created"]]);
      });

      it("expireIfInactive of an unknown id returns false and audits nothing", async () => {
        expect(
          await h.store.expireIfInactive(987_654, later(DAY), later(DAY)),
        ).toBe(false);
        expect(await h.auditEvents()).toEqual([]);
      });

      it("replaceToken leaves an inactive entry alone", async () => {
        const token = await createAlice();
        const before = await h.store.findByUserId(ALICE);
        expect(
          await h.store.replaceToken(
            ALICE,
            hashToken(`xbv1_${"B".repeat(43)}`),
            later(DAY), // cutoff after the entry's activity: inactive
            later(DAY),
          ),
        ).toBe(false);
        const after = await h.store.findByUserId(ALICE);
        expect(after?.tokenHash.equals(hashToken(token))).toBe(true);
        expect(after?.tokenIssuedAt).toEqual(before?.tokenIssuedAt);
        expect(await events()).toEqual([[ALICE, "created"]]);
      });
    });

    describe("A12: purgeInactiveEntries", () => {
      const DAY = 86_400_000;
      const purge = (batchSize?: number) =>
        purgeInactiveEntries({
          store: h.store,
          inactivityDays: 180,
          now: () => new Date(clock),
          batchSize,
        });

      it("deletes only inactive entries, one `expired` event each, and is re-runnable", async () => {
        for (const id of [1, 2, 3]) await vault.upsertKey(id, `old-${id}`);
        clock = new Date(T0.getTime() + 100 * DAY);
        const live: string[] = [];
        for (const id of [4, 5]) {
          const r = await vault.upsertKey(id, `live-${id}`);
          if (r.status === "created") live.push(r.token);
        }
        clock = new Date(T0.getTime() + 181 * DAY);

        expect(await purge()).toBe(3);
        for (const id of [1, 2, 3]) {
          expect(await h.store.findByUserId(id)).toBeNull();
        }
        for (const token of live)
          expect(await vault.resolve(token)).not.toBeNull();
        const expired = (await h.auditEvents()).filter(
          (e) => e.event === "expired",
        );
        expect(expired.map((e) => e.dcmUserId).sort()).toEqual([1, 2, 3]);
        expect(
          expired.every((e) => e.occurredAt.getTime() === clock.getTime()),
        ).toBe(true);

        expect(await purge()).toBe(0);
        expect(
          (await h.auditEvents()).filter((e) => e.event === "expired"),
        ).toHaveLength(3);
      });

      it("works through more entries than one batch", async () => {
        for (let id = 1; id <= 7; id++) await vault.upsertKey(id, "k");
        clock = new Date(T0.getTime() + 181 * DAY);
        expect(await purge(3)).toBe(7);
        expect(await purge(3)).toBe(0);
      });

      it("store.purgeInactive respects its limit", async () => {
        for (let id = 1; id <= 4; id++) await vault.upsertKey(id, "k");
        const cutoff = new Date(T0.getTime() + 1);
        expect(await h.store.purgeInactive(cutoff, cutoff, 3)).toBe(3);
        expect(await h.store.purgeInactive(cutoff, cutoff, 3)).toBe(1);
        expect(await h.store.purgeInactive(cutoff, cutoff, 3)).toBe(0);
      });
    });

    describe("A9: rekeyEntries", () => {
      const oldB64 = randomBytes(32).toString("base64");
      const newB64 = randomBytes(32).toString("base64");
      const oldRing = parseMasterKeyRing(`1:${oldB64}`);
      const rotated = parseMasterKeyRing(`2:${newB64},1:${oldB64}`);
      const newOnly = parseMasterKeyRing(`2:${newB64}`);
      const vaultWith = (ring: typeof oldRing) =>
        createKeyVault({
          store: h.store,
          masterKeys: ring,
          inactivityDays: 180,
          now: () => new Date(clock),
        });

      // Every rekey in these tests goes through this: it fails fast instead of
      // hanging if rekey stops making progress (an in-memory loop never
      // yields to Vitest's timeout timer).
      let listCalls = 0;
      const rekey = (
        opts: Omit<Parameters<typeof rekeyEntries>[0], "store">,
      ) => {
        listCalls = 0;
        const bounded = new Proxy(h.store, {
          get(target, prop, receiver) {
            const value: unknown = Reflect.get(target, prop, receiver);
            if (typeof value !== "function") return value;
            return (...args: unknown[]) => {
              if (prop === "listNotEncryptedWith" && ++listCalls > 20) {
                throw new Error("rekey is not making progress");
              }
              return (value as (...a: unknown[]) => unknown).apply(
                target,
                args,
              );
            };
          },
        });
        return rekeyEntries({ ...opts, store: bounded });
      };

      async function seed(ids: number[]) {
        const old = vaultWith(oldRing);
        const tokens = new Map<number, string>();
        for (const id of ids) {
          const r = await old.upsertKey(id, `key-${id}`);
          if (r.status === "created") tokens.set(id, r.token);
        }
        return tokens;
      }

      it("moves every entry to the active key; the old key can then be dropped", async () => {
        const tokens = await seed([1, 2, 3]);
        const before = await vault.status(1);
        advance(MINUTE);

        expect(await rekey({ masterKeys: rotated })).toEqual({
          reencrypted: 3,
          changedConcurrently: 0,
          undecryptable: 0,
        });
        for (const id of [1, 2, 3]) {
          expect((await h.store.findByUserId(id))?.sealed.masterKeyId).toBe(2);
        }
        // Not user activity: timestamps and expiry unchanged, no audit event.
        // Checked before resolving below, because resolving is activity.
        const after = await vault.status(1);
        expect(after?.keyUpdatedAt).toEqual(before?.keyUpdatedAt);
        expect(after?.expiresAt).toEqual(before?.expiresAt);
        expect((await h.auditEvents()).map((e) => e.event)).toEqual([
          "created",
          "created",
          "created",
        ]);
        const fresh = vaultWith(newOnly);
        for (const [id, token] of tokens) {
          expect(await fresh.resolve(token)).toEqual({
            dcmUserId: id,
            apiKey: `key-${id}`,
          });
        }

        expect(await rekey({ masterKeys: rotated })).toEqual({
          reencrypted: 0,
          changedConcurrently: 0,
          undecryptable: 0,
        });
      });

      it("counts undecryptable rows once and still finishes, across batches", async () => {
        await seed([1, 2, 3, 4, 5]);
        for (const id of [1, 3, 5]) await h.corruptCiphertext(id);
        expect(await rekey({ masterKeys: rotated, batchSize: 2 })).toEqual({
          reencrypted: 2,
          changedConcurrently: 0,
          undecryptable: 3,
        });
        expect(listCalls).toBe(4); // pages of 2, 2, 1, then an empty page
        // The corrupted rows keep their old key id, so the operator sees them.
        expect((await h.store.findByUserId(1))?.sealed.masterKeyId).toBe(1);
        expect((await h.store.findByUserId(2))?.sealed.masterKeyId).toBe(2);
      });

      it("counts rows whose key id is missing from the ring as undecryptable", async () => {
        await seed([1]);
        const unrelated = parseMasterKeyRing(
          `3:${randomBytes(32).toString("base64")}`,
        );
        expect(await rekey({ masterKeys: unrelated })).toEqual({
          reencrypted: 0,
          changedConcurrently: 0,
          undecryptable: 1,
        });
      });

      it("never overwrites a key that changed after it was read", async () => {
        const tokens = await seed([1]);
        const [stale] = await h.store.listNotEncryptedWith(2, 0, 10);
        // An app instance still on the old ring replaces the user's key.
        await vaultWith(oldRing).upsertKey(1, "brand-new-key");

        const resealed = {
          ...stale!.sealed,
          masterKeyId: 2,
          iv: Buffer.alloc(12, 7),
        };
        expect(
          await h.store.reencrypt(stale!.id, stale!.sealed, resealed),
        ).toBe(false);
        expect(await vaultWith(rotated).resolve(tokens.get(1)!)).toEqual({
          dcmUserId: 1,
          apiKey: "brand-new-key",
        });
      });

      it("listNotEncryptedWith pages by id and skips rows on the given key", async () => {
        await seed([1, 2, 3]);
        await rekey({ masterKeys: rotated });
        await seed([4, 5, 6]); // these are on key 1
        const page1 = await h.store.listNotEncryptedWith(2, 0, 2);
        expect(page1.map((r) => r.dcmUserId)).toEqual([4, 5]);
        const page2 = await h.store.listNotEncryptedWith(2, page1[1]!.id, 2);
        expect(page2.map((r) => r.dcmUserId)).toEqual([6]);
        expect(await h.store.listNotEncryptedWith(2, page2[0]!.id, 2)).toEqual(
          [],
        );
      });
    });

    describe("ping (readiness, SPEC-http-transport.md H15)", () => {
      it("resolves, writes no audit event and changes no entry", async () => {
        const r = await vault.upsertKey(ALICE, KEY_A);
        if (r.status !== "created") throw new Error("unreachable");
        const before = await h.store.findByUserId(ALICE);
        const eventsBefore = await h.auditEvents();

        advance(10 * MINUTE);
        await expect(vault.ping()).resolves.toBeUndefined();

        expect(await h.store.findByUserId(ALICE)).toEqual(before);
        expect(await h.auditEvents()).toEqual(eventsBefore);
      });

      it("works on an empty vault", async () => {
        await expect(vault.ping()).resolves.toBeUndefined();
      });
    });

    describe("input validation", () => {
      it.each([0, -1, 1.5, 2 ** 32, Number.NaN, "101", null])(
        "rejects dcmUserId %j",
        async (id) => {
          await expect(
            vault.upsertKey(id as unknown as number, KEY_A),
          ).rejects.toThrow(VaultInputError);
        },
      );

      it.each(["reissueToken", "revoke", "status"] as const)(
        "%s rejects an invalid dcmUserId and writes nothing",
        async (method) => {
          for (const id of [0, -1, 1.5, 2 ** 32, "101"]) {
            await expect(
              vault[method](id as unknown as number),
            ).rejects.toThrow(VaultInputError);
          }
          expect(await h.auditEvents()).toEqual([]);
        },
      );

      it.each([
        ["empty", ""],
        ["1025 characters", "x".repeat(1025)],
        ["over 2048 UTF-8 bytes", "€".repeat(683)],
        ["not a string", 12345],
      ])("rejects an apiKey that is %s", async (_label, key) => {
        await expect(
          vault.upsertKey(ALICE, key as unknown as string),
        ).rejects.toThrow(VaultInputError);
      });

      it("accepts the largest allowed keys", async () => {
        for (const [id, key] of [
          [1, "x".repeat(1024)],
          [2, "€".repeat(682)],
          [3, "k"],
        ] as const) {
          const r = await vault.upsertKey(id, key);
          if (r.status !== "created") throw new Error("unreachable");
          expect((await vault.resolve(r.token))?.apiKey).toBe(key);
        }
        expect(await vault.upsertKey(2 ** 32 - 1, "k")).toMatchObject({
          status: "created",
        });
      });

      it("rejected input writes nothing and never echoes the value", async () => {
        const err = await vault
          .upsertKey(ALICE, `${"CANARY".repeat(200)}`)
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(VaultInputError);
        expect(String(err)).not.toContain("CANARY");
        expect(await h.store.findByUserId(ALICE)).toBeNull();
        expect(await h.auditEvents()).toEqual([]);
      });
    });
  });
}
