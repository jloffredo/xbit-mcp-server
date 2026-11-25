import type { SealedKey } from "../../src/vault/crypto.js";
import {
  isInactive,
  type AuditEvent,
  type AuditRecord,
  type NewVaultRow,
  type VaultRow,
  type VaultStore,
} from "../../src/vault/store.js";

// In-memory VaultStore for tests. Not shipped.
//
// It mimics a database: values are copied on the way in and out (no shared
// Buffers or Dates), token hashes are unique, and each method finishes its
// read-check-write without awaiting in between, so it is atomic the way a
// transaction is.

const copySealed = (s: SealedKey): SealedKey => ({
  ciphertext: Buffer.from(s.ciphertext),
  iv: Buffer.from(s.iv),
  tag: Buffer.from(s.tag),
  masterKeyId: s.masterKeyId,
});

const copyRow = (r: VaultRow): VaultRow => ({
  ...r,
  tokenHash: Buffer.from(r.tokenHash),
  sealed: copySealed(r.sealed),
  createdAt: new Date(r.createdAt),
  keyUpdatedAt: new Date(r.keyUpdatedAt),
  tokenIssuedAt: new Date(r.tokenIssuedAt),
  lastUsedAt: r.lastUsedAt && new Date(r.lastUsedAt),
});

export class MemoryVaultStore implements VaultStore {
  readonly #rows = new Map<number, VaultRow>(); // by dcmUserId
  readonly #audit: AuditRecord[] = [];
  #nextId = 1;
  #closed = false;

  async findByTokenHash(tokenHash: Buffer): Promise<VaultRow | null> {
    this.#open();
    for (const row of this.#rows.values()) {
      if (row.tokenHash.equals(tokenHash)) return copyRow(row);
    }
    return null;
  }

  async findByUserId(dcmUserId: number): Promise<VaultRow | null> {
    this.#open();
    const row = this.#rows.get(dcmUserId);
    return row ? copyRow(row) : null;
  }

  async upsert(
    row: NewVaultRow,
    inactiveBefore: Date,
    at: Date,
  ): Promise<"created" | "updated"> {
    this.#open();
    const existing = this.#rows.get(row.dcmUserId);
    if (existing && isInactive(existing, inactiveBefore)) {
      this.#rows.delete(row.dcmUserId);
      this.#log(row.dcmUserId, "expired", at);
    } else if (existing) {
      existing.sealed = copySealed(row.sealed);
      existing.keyUpdatedAt = new Date(at);
      this.#log(row.dcmUserId, "key_replaced", at);
      return "updated";
    }
    this.#assertUniqueTokenHash(row.tokenHash);
    this.#rows.set(row.dcmUserId, {
      id: this.#nextId++,
      dcmUserId: row.dcmUserId,
      tokenHash: Buffer.from(row.tokenHash),
      sealed: copySealed(row.sealed),
      createdAt: new Date(at),
      keyUpdatedAt: new Date(at),
      tokenIssuedAt: new Date(at),
      lastUsedAt: null,
    });
    this.#log(row.dcmUserId, "created", at);
    return "created";
  }

  async replaceToken(
    dcmUserId: number,
    tokenHash: Buffer,
    inactiveBefore: Date,
    at: Date,
  ): Promise<boolean> {
    this.#open();
    const row = this.#rows.get(dcmUserId);
    if (!row || isInactive(row, inactiveBefore)) return false;
    this.#assertUniqueTokenHash(tokenHash);
    row.tokenHash = Buffer.from(tokenHash);
    row.tokenIssuedAt = new Date(at);
    this.#log(dcmUserId, "token_reissued", at);
    return true;
  }

  async delete(dcmUserId: number, at: Date): Promise<boolean> {
    this.#open();
    if (!this.#rows.delete(dcmUserId)) return false;
    this.#log(dcmUserId, "revoked", at);
    return true;
  }

  async expireIfInactive(
    id: number,
    inactiveBefore: Date,
    at: Date,
  ): Promise<boolean> {
    this.#open();
    for (const row of this.#rows.values()) {
      if (row.id !== id) continue;
      if (!isInactive(row, inactiveBefore)) return false;
      this.#rows.delete(row.dcmUserId);
      this.#log(row.dcmUserId, "expired", at);
      return true;
    }
    return false;
  }

  async purgeInactive(
    inactiveBefore: Date,
    at: Date,
    limit: number,
  ): Promise<number> {
    this.#open();
    const candidates = [...this.#rows.values()]
      .filter((r) => isInactive(r, inactiveBefore))
      .sort((a, b) => a.id - b.id)
      .slice(0, limit);
    let expired = 0;
    for (const row of candidates) {
      if (await this.expireIfInactive(row.id, inactiveBefore, at)) expired++;
    }
    return expired;
  }

  async touch(id: number, at: Date, ifOlderThan: Date): Promise<void> {
    this.#open();
    for (const row of this.#rows.values()) {
      if (row.id !== id) continue;
      if (!row.lastUsedAt || row.lastUsedAt < ifOlderThan) {
        row.lastUsedAt = new Date(at);
      }
    }
  }

  async listNotEncryptedWith(
    masterKeyId: number,
    afterId: number,
    limit: number,
  ): Promise<VaultRow[]> {
    this.#open();
    return [...this.#rows.values()]
      .filter((r) => r.sealed.masterKeyId !== masterKeyId && r.id > afterId)
      .sort((a, b) => a.id - b.id)
      .slice(0, limit)
      .map(copyRow);
  }

  async reencrypt(
    id: number,
    from: SealedKey,
    to: SealedKey,
  ): Promise<boolean> {
    this.#open();
    for (const row of this.#rows.values()) {
      if (row.id !== id) continue;
      if (
        row.sealed.masterKeyId !== from.masterKeyId ||
        !row.sealed.iv.equals(from.iv)
      ) {
        return false;
      }
      row.sealed = copySealed(to);
      return true;
    }
    return false;
  }

  async ping(): Promise<void> {
    this.#open();
  }

  async close(): Promise<void> {
    this.#closed = true;
  }

  // Test hooks: the contract suite reaches through these to inspect and
  // tamper with "the database" directly.

  auditEvents(): AuditRecord[] {
    return this.#audit.map((a) => ({
      ...a,
      occurredAt: new Date(a.occurredAt),
    }));
  }

  swapSealedKeys(a: number, b: number): void {
    const ra = this.#mustGet(a);
    const rb = this.#mustGet(b);
    [ra.sealed, rb.sealed] = [rb.sealed, ra.sealed];
  }

  corruptCiphertext(dcmUserId: number): void {
    const row = this.#mustGet(dcmUserId);
    row.sealed.ciphertext[0] = row.sealed.ciphertext[0]! ^ 0x01;
  }

  #mustGet(dcmUserId: number): VaultRow {
    const row = this.#rows.get(dcmUserId);
    if (!row) throw new Error(`memory-store: no row for user ${dcmUserId}`);
    return row;
  }

  #assertUniqueTokenHash(tokenHash: Buffer): void {
    for (const row of this.#rows.values()) {
      if (row.tokenHash.equals(tokenHash)) {
        throw new Error("memory-store: duplicate token_hash");
      }
    }
  }

  #log(dcmUserId: number, event: AuditEvent, at: Date): void {
    this.#audit.push({ dcmUserId, event, occurredAt: new Date(at) });
  }

  #open(): void {
    if (this.#closed) throw new Error("memory-store: closed");
  }
}
