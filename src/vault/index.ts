import { z } from "zod";
import { aadFor, open, seal, type MasterKeyRing } from "./crypto.js";
import {
  VaultInputError,
  VaultIntegrityError,
  VaultSchemaError,
  VaultUnavailableError,
} from "./errors.js";
import { isInactive, lastActivity, type VaultStore } from "./store.js";
import { generateToken, hashToken, isWellFormedToken } from "./token.js";

// The vault's public API (SPEC-key-vault.md, "Public API"). Other modules
// import from this file only.

export {
  VaultInputError,
  VaultIntegrityError,
  VaultSchemaError,
  VaultUnavailableError,
};
export {
  loadVaultConfig,
  loadVaultDbConfig,
  loadVaultPurgeConfig,
} from "./config.js";
export type { VaultConfig, VaultDbConfig } from "./config.js";
export { createMysqlVaultStore } from "./mysql-store.js";
export {
  purgeInactiveEntries,
  rekeyEntries,
  type RekeyResult,
} from "./maintenance.js";
export type { MasterKeyRing } from "./crypto.js";
export type { VaultStore } from "./store.js";

export type UpsertResult =
  { status: "created"; token: string } | { status: "updated" };

export interface ResolvedEntry {
  dcmUserId: number;
  apiKey: string;
}

export interface KeyVault {
  /** Store a user's key. The token is returned only when the entry is created. */
  upsertKey(dcmUserId: number, apiKey: string): Promise<UpsertResult>;
  /** The user and key behind a token, or null if the token is not live. */
  resolve(token: string): Promise<ResolvedEntry | null>;
  /** Give a live entry a new token; the old one stops working at once. Null if none. */
  reissueToken(dcmUserId: number): Promise<string | null>;
  /** Delete the entry and its key. False if there was none. */
  revoke(dcmUserId: number): Promise<boolean>;
  /** Timestamps only, never secrets. Null if there is no entry. */
  status(dcmUserId: number): Promise<VaultEntryStatus | null>;
  /** Resolves if storage answers; throws VaultUnavailableError if not. No rows or audit events. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export interface VaultEntryStatus {
  createdAt: Date;
  keyUpdatedAt: Date;
  tokenIssuedAt: Date;
  lastUsedAt: Date | null;
  /** Last activity + inactivityDays. */
  expiresAt: Date;
}

export interface KeyVaultDeps {
  store: VaultStore;
  masterKeys: MasterKeyRing;
  inactivityDays: number;
  now?: () => Date;
}

const DAY_MS = 86_400_000;
const TOUCH_INTERVAL_MS = 5 * 60_000;
const MAX_KEY_CHARS = 1024;
// The ciphertext column is VARBINARY(2048), and GCM ciphertext is as long as the plaintext.
const MAX_KEY_UTF8_BYTES = 2048;

const DcmUserId = z
  .number()
  .int()
  .min(1)
  .max(2 ** 32 - 1);
const ApiKey = z
  .string()
  .min(1)
  .max(MAX_KEY_CHARS)
  .refine((k) => Buffer.byteLength(k, "utf8") <= MAX_KEY_UTF8_BYTES);
const InactivityDays = z.number().int().min(1).max(3650);

// Fixed messages: a rejected value is never echoed back.
function checkUserId(value: unknown): number {
  const parsed = DcmUserId.safeParse(value);
  if (!parsed.success) {
    throw new VaultInputError(
      "dcmUserId must be an integer from 1 to 4294967295",
    );
  }
  return parsed.data;
}

function checkApiKey(value: unknown): string {
  const parsed = ApiKey.safeParse(value);
  if (!parsed.success) {
    throw new VaultInputError(
      `apiKey must be 1 to ${MAX_KEY_CHARS} characters and at most ${MAX_KEY_UTF8_BYTES} bytes as UTF-8`,
    );
  }
  return parsed.data;
}

/**
 * Run a store call. The vault's own errors pass through; anything else (a
 * driver error, which can carry SQL text and parameters) becomes a
 * VaultUnavailableError with a fixed message and the original only as `cause`.
 */
async function guard<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (
      err instanceof VaultInputError ||
      err instanceof VaultIntegrityError ||
      err instanceof VaultUnavailableError
    ) {
      throw err;
    }
    throw new VaultUnavailableError({ cause: err });
  }
}

export function createKeyVault(deps: KeyVaultDeps): KeyVault {
  const { store, masterKeys } = deps;
  const now = deps.now ?? (() => new Date());
  if (!InactivityDays.safeParse(deps.inactivityDays).success) {
    throw new VaultInputError(
      "inactivityDays must be an integer from 1 to 3650",
    );
  }
  const inactivityMs = deps.inactivityDays * DAY_MS;
  const inactiveBefore = (at: Date) => new Date(at.getTime() - inactivityMs);

  return {
    async upsertKey(dcmUserId, apiKey) {
      const id = checkUserId(dcmUserId);
      const key = checkApiKey(apiKey);
      const at = now();
      // Generated every time, used only if the store creates the entry.
      const token = generateToken();
      const sealed = seal(masterKeys, key, aadFor(id));
      const status = await guard(() =>
        store.upsert(
          { dcmUserId: id, tokenHash: hashToken(token), sealed },
          inactiveBefore(at),
          at,
        ),
      );
      return status === "created" ? { status, token } : { status };
    },

    async resolve(token) {
      if (!isWellFormedToken(token)) return null;
      const at = now();
      const row = await guard(() => store.findByTokenHash(hashToken(token)));
      if (!row) return null;
      const cutoff = inactiveBefore(at);
      if (isInactive(row, cutoff)) {
        // Deleted only if still inactive, so a concurrent change wins. Either
        // way this token is dead: a key replacement on an inactive entry
        // creates a new token, never revives this one.
        await guard(() => store.expireIfInactive(row.id, cutoff, at));
        return null;
      }
      // Throws VaultIntegrityError before anything is written.
      const apiKey = open(masterKeys, row.sealed, aadFor(row.dcmUserId));
      await guard(() =>
        store.touch(row.id, at, new Date(at.getTime() - TOUCH_INTERVAL_MS)),
      );
      return { dcmUserId: row.dcmUserId, apiKey };
    },

    async reissueToken(dcmUserId) {
      const id = checkUserId(dcmUserId);
      const at = now();
      const token = generateToken();
      const replaced = await guard(() =>
        store.replaceToken(id, hashToken(token), inactiveBefore(at), at),
      );
      return replaced ? token : null;
    },

    async revoke(dcmUserId) {
      const id = checkUserId(dcmUserId);
      const at = now();
      const row = await guard(() => store.findByUserId(id));
      if (!row) return false;
      const cutoff = inactiveBefore(at);
      // An inactive entry is already dead: record what really happened to it.
      // If a concurrent change made it active again, fall through and revoke.
      if (
        isInactive(row, cutoff) &&
        (await guard(() => store.expireIfInactive(row.id, cutoff, at)))
      ) {
        return false;
      }
      return guard(() => store.delete(id, at));
    },

    async status(dcmUserId) {
      const id = checkUserId(dcmUserId);
      const row = await guard(() => store.findByUserId(id));
      if (!row || isInactive(row, inactiveBefore(now()))) return null;
      // Build the result field by field so nothing else on the row can leak.
      return {
        createdAt: row.createdAt,
        keyUpdatedAt: row.keyUpdatedAt,
        tokenIssuedAt: row.tokenIssuedAt,
        lastUsedAt: row.lastUsedAt,
        expiresAt: new Date(lastActivity(row).getTime() + inactivityMs),
      };
    },

    async ping() {
      await guard(() => store.ping());
    },

    async close() {
      await guard(() => store.close());
    },
  };
}
