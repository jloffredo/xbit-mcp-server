import { aadFor, open, seal, type MasterKeyRing } from "./crypto.js";
import {
  VaultInputError,
  VaultIntegrityError,
  VaultUnavailableError,
} from "./errors.js";
import type { VaultStore } from "./store.js";

// Operator jobs (SPEC-key-vault.md, A9 and A12). Kept apart from the KeyVault
// API so each job gets only the secrets it needs: purge never sees the
// master keys.

const DAY_MS = 86_400_000;

/** Same mapping as the vault: our own errors pass, driver errors are wrapped. */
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

function positiveInt(value: number, name: string, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new VaultInputError(`${name} must be an integer from 1 to ${max}`);
  }
  return value;
}

/** Expire every inactive entry (A12). Returns how many were expired. */
export async function purgeInactiveEntries(deps: {
  store: VaultStore;
  inactivityDays: number;
  now?: () => Date;
  batchSize?: number;
}): Promise<number> {
  const days = positiveInt(deps.inactivityDays, "inactivityDays", 3650);
  const batch = positiveInt(deps.batchSize ?? 500, "batchSize", 10_000);
  const at = (deps.now ?? (() => new Date()))();
  const cutoff = new Date(at.getTime() - days * DAY_MS);
  let total = 0;
  for (;;) {
    const n = await guard(() => deps.store.purgeInactive(cutoff, at, batch));
    if (n === 0) return total;
    total += n;
  }
}

export interface RekeyResult {
  /** Now sealed with the active key. */
  reencrypted: number;
  /** The key changed between reading and writing; left alone. */
  changedConcurrently: number;
  /** Could not be decrypted with the ring; still on its old key id. */
  undecryptable: number;
}

/** Re-seal every entry that isn't on the ring's active key (A9). */
export async function rekeyEntries(deps: {
  store: VaultStore;
  masterKeys: MasterKeyRing;
  batchSize?: number;
}): Promise<RekeyResult> {
  const { store, masterKeys } = deps;
  const batch = positiveInt(deps.batchSize ?? 100, "batchSize", 10_000);
  const result: RekeyResult = {
    reencrypted: 0,
    changedConcurrently: 0,
    undecryptable: 0,
  };
  let afterId = 0;
  for (;;) {
    const rows = await guard(() =>
      store.listNotEncryptedWith(masterKeys.activeId, afterId, batch),
    );
    if (rows.length === 0) return result;
    for (const row of rows) {
      afterId = row.id;
      const aad = aadFor(row.dcmUserId);
      let apiKey: string;
      try {
        apiKey = open(masterKeys, row.sealed, aad);
      } catch (err) {
        if (!(err instanceof VaultIntegrityError)) throw err;
        result.undecryptable++;
        continue;
      }
      const swapped = await guard(() =>
        store.reencrypt(row.id, row.sealed, seal(masterKeys, apiKey, aad)),
      );
      if (swapped) result.reencrypted++;
      else result.changedConcurrently++;
    }
  }
}
