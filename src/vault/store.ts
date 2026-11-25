import type { SealedKey } from "./crypto.js";

// Storage contract for the vault (tasks/plan.md, "Architecture Decisions").
//
// A store holds bytes, never secrets: ciphertext and token hashes only. The
// vault does all crypto. Each method that changes something is one atomic
// operation, and it writes its own audit event in the same transaction.
//
// Time always comes in as a parameter. Stores never read a clock, so tests
// control every time-based rule on every implementation.

export type AuditEvent =
  "created" | "key_replaced" | "token_reissued" | "revoked" | "expired";

export interface AuditRecord {
  dcmUserId: number;
  event: AuditEvent;
  occurredAt: Date;
}

export interface VaultRow {
  id: number;
  dcmUserId: number;
  tokenHash: Buffer;
  sealed: SealedKey;
  createdAt: Date;
  keyUpdatedAt: Date;
  tokenIssuedAt: Date;
  lastUsedAt: Date | null;
}

export interface NewVaultRow {
  dcmUserId: number;
  /** Used only when a new entry is created. An update keeps the existing token. */
  tokenHash: Buffer;
  sealed: SealedKey;
}

export interface VaultStore {
  findByTokenHash(tokenHash: Buffer): Promise<VaultRow | null>;
  findByUserId(dcmUserId: number): Promise<VaultRow | null>;

  /**
   * Create the user's entry (audit `created`) or replace its key and keep
   * its token (audit `key_replaced`). An entry that is inactive as of
   * `inactiveBefore` is expired first (audit `expired`) and then created
   * fresh, so its old token never comes back.
   */
  upsert(
    row: NewVaultRow,
    inactiveBefore: Date,
    at: Date,
  ): Promise<"created" | "updated">;

  /** New token for a live entry (audit `token_reissued`). False if absent or inactive. */
  replaceToken(
    dcmUserId: number,
    tokenHash: Buffer,
    inactiveBefore: Date,
    at: Date,
  ): Promise<boolean>;

  /** Hard-delete (audit `revoked`). False if there was no entry. */
  delete(dcmUserId: number, at: Date): Promise<boolean>;

  /** Delete this entry if it is still inactive (audit `expired`). */
  expireIfInactive(
    id: number,
    inactiveBefore: Date,
    at: Date,
  ): Promise<boolean>;

  /**
   * Expire up to `limit` inactive entries, each atomically and re-checked
   * under its row lock like expireIfInactive (audit `expired` each). Returns
   * how many were expired; 0 means none are left.
   */
  purgeInactive(inactiveBefore: Date, at: Date, limit: number): Promise<number>;

  /** Set last_used_at = at, but only if it is NULL or older than `ifOlderThan`. */
  touch(id: number, at: Date, ifOlderThan: Date): Promise<void>;

  /**
   * Rows sealed with any master key other than `masterKeyId`, with id greater
   * than `afterId`, in id order (for rekey). Paging by id means rows that
   * can't be re-encrypted are never returned again.
   */
  listNotEncryptedWith(
    masterKeyId: number,
    afterId: number,
    limit: number,
  ): Promise<VaultRow[]>;

  /**
   * Compare-and-swap: replace the key material with `to` only if the row still
   * holds exactly `from` (matched by master key id and IV, which is unique per
   * encryption). False if the key changed meanwhile. Not an audit event, and
   * not user activity: key_updated_at is untouched.
   */
  reencrypt(id: number, from: SealedKey, to: SealedKey): Promise<boolean>;

  /** Cheap round trip to storage (readiness). Reads and writes no rows. */
  ping(): Promise<void>;

  close(): Promise<void>;
}

/** Latest of last use, key replacement and token issue (SPEC A11). */
export function lastActivity(row: VaultRow): Date {
  const times = [row.keyUpdatedAt, row.tokenIssuedAt, row.lastUsedAt]
    .filter((d): d is Date => d !== null)
    .map((d) => d.getTime());
  return new Date(Math.max(...times));
}

export function isInactive(row: VaultRow, inactiveBefore: Date): boolean {
  return lastActivity(row).getTime() < inactiveBefore.getTime();
}
