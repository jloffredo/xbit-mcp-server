import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { VaultInputError, VaultIntegrityError } from "./errors.js";

// AES-256-GCM envelope for stored DCM API keys (SPEC-key-vault.md, "Key encryption").

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_KEY_ID = 65535;
// Standard base64 of exactly 32 bytes, as printed by `openssl rand -base64 32`.
const KEY_B64 = /^[A-Za-z0-9+/]{43}=$/;
const KEY_ID = /^[1-9]\d{0,4}$/;

export interface SealedKey {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
  masterKeyId: number;
}

/**
 * Master keys by id. The first id is active (used to seal); every id can open.
 * Key bytes live in a private field and never appear when the ring is
 * inspected, stringified or serialized.
 */
export class MasterKeyRing {
  readonly #keys: ReadonlyMap<number, Buffer>;
  readonly activeId: number;

  /** @internal Use parseMasterKeyRing. */
  constructor(entries: ReadonlyArray<readonly [number, Buffer]>) {
    const first = entries[0];
    if (!first) throw new VaultInputError("VAULT_MASTER_KEYS is empty");
    this.#keys = new Map(entries);
    this.activeId = first[0];
  }

  get ids(): number[] {
    return [...this.#keys.keys()];
  }

  /** @internal */
  keyFor(id: number): Buffer | undefined {
    return this.#keys.get(id);
  }

  toJSON() {
    return { activeId: this.activeId, ids: this.ids };
  }

  toString() {
    return `MasterKeyRing(active=${this.activeId}, ids=${this.ids.join(",")})`;
  }

  [Symbol.for("nodejs.util.inspect.custom")]() {
    return this.toString();
  }
}

/**
 * Parse `id:base64key[,id:base64key…]`. Error messages name the entry's
 * position, never its content.
 */
export function parseMasterKeyRing(value: string): MasterKeyRing {
  if (value.trim() === "") {
    throw new VaultInputError("VAULT_MASTER_KEYS is empty");
  }
  const parts = value.split(",").map((p) => p.trim());
  if (parts.every((p) => p === "")) {
    throw new VaultInputError("VAULT_MASTER_KEYS is empty");
  }

  const entries: Array<[number, Buffer]> = [];
  const seen = new Set<number>();
  parts.forEach((part, index) => {
    const where = `VAULT_MASTER_KEYS entry ${index + 1}`;
    const sep = part.indexOf(":");
    if (sep === -1) {
      throw new VaultInputError(`${where} must look like <id>:<base64 key>`);
    }
    const idText = part.slice(0, sep);
    const keyText = part.slice(sep + 1);
    if (!KEY_ID.test(idText) || Number(idText) > MAX_KEY_ID) {
      throw new VaultInputError(
        `${where} id must be an integer from 1 to ${MAX_KEY_ID}`,
      );
    }
    const id = Number(idText);
    if (seen.has(id)) {
      throw new VaultInputError(`${where} repeats an id used earlier`);
    }
    if (!KEY_B64.test(keyText)) {
      throw new VaultInputError(
        `${where} key must be standard base64 of exactly ${KEY_BYTES} bytes`,
      );
    }
    seen.add(id);
    entries.push([id, Buffer.from(keyText, "base64")]);
  });
  return new MasterKeyRing(entries);
}

/** Associated data that ties a ciphertext to its owner's row. */
export function aadFor(dcmUserId: number): string {
  return `xbit-key-vault:v1:${dcmUserId}`;
}

/** Encrypt with the ring's active key and a fresh random IV. */
export function seal(
  ring: MasterKeyRing,
  plaintext: string,
  aad: string,
): SealedKey {
  const key = ring.keyFor(ring.activeId);
  if (!key) throw new VaultIntegrityError();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return {
    ciphertext,
    iv,
    tag: cipher.getAuthTag(),
    masterKeyId: ring.activeId,
  };
}

/**
 * Decrypt and authenticate. Any failure (unknown key id, malformed IV or tag,
 * wrong AAD, modified bytes) is a VaultIntegrityError with a fixed message.
 */
export function open(
  ring: MasterKeyRing,
  sealed: SealedKey,
  aad: string,
): string {
  const key = ring.keyFor(sealed.masterKeyId);
  // Check lengths explicitly. Node 22 (our minimum) accepts a truncated GCM
  // tag, e.g. 4 bytes, unless authTagLength is set, which makes forgery far easier.
  // Verified 2026-11-24 on v22.12.0; Node 26 rejects short tags on its own.
  if (
    !key ||
    sealed.iv.length !== IV_BYTES ||
    sealed.tag.length !== TAG_BYTES
  ) {
    throw new VaultIntegrityError();
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, sealed.iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(sealed.tag);
    return Buffer.concat([
      decipher.update(sealed.ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch (cause) {
    throw new VaultIntegrityError({ cause });
  }
}
