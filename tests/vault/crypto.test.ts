import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  aadFor,
  open,
  parseMasterKeyRing,
  seal,
  type SealedKey,
} from "../../src/vault/crypto.js";
import {
  VaultInputError,
  VaultIntegrityError,
} from "../../src/vault/errors.js";

const keyB64 = () => randomBytes(32).toString("base64");
const API_KEY = "dcm-api-key-CANARY-0123456789";

function flipBit(buf: Buffer, index = 0): Buffer {
  const copy = Buffer.from(buf);
  copy[index] = copy[index]! ^ 0x01;
  return copy;
}

describe("aadFor", () => {
  it("binds the ciphertext to a versioned, user-specific context", () => {
    expect(aadFor(42)).toBe("xbit-key-vault:v1:42");
  });
});

describe("seal / open", () => {
  const ring = parseMasterKeyRing(`1:${keyB64()}`);

  it("round-trips a key", () => {
    const sealed = seal(ring, API_KEY, aadFor(7));
    expect(open(ring, sealed, aadFor(7))).toBe(API_KEY);
  });

  it("round-trips non-ASCII and maximum-length keys", () => {
    for (const plaintext of ["clé-ñ-🔑", "x".repeat(1024)]) {
      expect(open(ring, seal(ring, plaintext, aadFor(1)), aadFor(1))).toBe(
        plaintext,
      );
    }
  });

  it("produces AES-GCM-shaped output tagged with the active key id", () => {
    const sealed = seal(ring, API_KEY, aadFor(7));
    expect(sealed.iv).toHaveLength(12);
    expect(sealed.tag).toHaveLength(16);
    expect(sealed.ciphertext).toHaveLength(Buffer.byteLength(API_KEY));
    expect(sealed.masterKeyId).toBe(1);
    expect(sealed.ciphertext.toString("utf8")).not.toContain("CANARY");
  });

  it("uses a fresh IV for every seal", () => {
    const a = seal(ring, API_KEY, aadFor(7));
    const b = seal(ring, API_KEY, aadFor(7));
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  describe("rejects tampering with VaultIntegrityError", () => {
    const sealed = seal(ring, API_KEY, aadFor(7));
    const cases: Array<[string, SealedKey]> = [
      [
        "ciphertext bit flip",
        { ...sealed, ciphertext: flipBit(sealed.ciphertext) },
      ],
      [
        "last ciphertext byte flip",
        {
          ...sealed,
          ciphertext: flipBit(sealed.ciphertext, sealed.ciphertext.length - 1),
        },
      ],
      ["iv bit flip", { ...sealed, iv: flipBit(sealed.iv) }],
      ["tag bit flip", { ...sealed, tag: flipBit(sealed.tag) }],
      ["truncated tag", { ...sealed, tag: sealed.tag.subarray(0, 4) }],
      ["empty tag", { ...sealed, tag: Buffer.alloc(0) }],
      ["short iv", { ...sealed, iv: sealed.iv.subarray(0, 8) }],
      [
        "truncated ciphertext",
        { ...sealed, ciphertext: sealed.ciphertext.subarray(1) },
      ],
    ];
    it.each(cases)("%s", (_label, tampered) => {
      expect(() => open(ring, tampered, aadFor(7))).toThrow(
        VaultIntegrityError,
      );
    });
  });

  it("refuses to open a ciphertext under another user's AAD", () => {
    const sealed = seal(ring, API_KEY, aadFor(7));
    expect(() => open(ring, sealed, aadFor(8))).toThrow(VaultIntegrityError);
  });

  it("refuses an unknown master key id", () => {
    const sealed = seal(ring, API_KEY, aadFor(7));
    expect(() => open(ring, { ...sealed, masterKeyId: 9 }, aadFor(7))).toThrow(
      VaultIntegrityError,
    );
  });

  it("refuses data sealed under a different key that reuses the same id", () => {
    const other = parseMasterKeyRing(`1:${keyB64()}`);
    const sealed = seal(other, API_KEY, aadFor(7));
    expect(() => open(ring, sealed, aadFor(7))).toThrow(VaultIntegrityError);
  });

  it("never mentions key material or plaintext in integrity errors", () => {
    const sealed = seal(ring, API_KEY, aadFor(7));
    try {
      open(ring, { ...sealed, tag: flipBit(sealed.tag) }, aadFor(7));
      expect.unreachable();
    } catch (err) {
      const text = `${String(err)} ${(err as Error).stack ?? ""}`;
      expect(text).not.toContain("CANARY");
      expect(text).not.toContain(sealed.tag.toString("hex"));
    }
  });
});

describe("master key ring", () => {
  it("seals with the first (active) key and opens with any key in the ring", () => {
    const oldKey = keyB64();
    const oldRing = parseMasterKeyRing(`1:${oldKey}`);
    const sealedOld = seal(oldRing, API_KEY, aadFor(3));

    const rotated = parseMasterKeyRing(`2:${keyB64()},1:${oldKey}`);
    expect(rotated.activeId).toBe(2);
    expect(rotated.ids).toEqual([2, 1]);
    expect(open(rotated, sealedOld, aadFor(3))).toBe(API_KEY);

    const sealedNew = seal(rotated, API_KEY, aadFor(3));
    expect(sealedNew.masterKeyId).toBe(2);
    expect(() => open(oldRing, sealedNew, aadFor(3))).toThrow(
      VaultIntegrityError,
    );
  });

  it("tolerates whitespace around entries", () => {
    const ring = parseMasterKeyRing(` 5:${keyB64()} , 4:${keyB64()} `);
    expect(ring.ids).toEqual([5, 4]);
  });

  it("does not reveal key material when inspected or serialized", () => {
    const k = keyB64();
    const ring = parseMasterKeyRing(`2:${k}`);
    const raw = Buffer.from(k, "base64");
    for (const text of [
      inspect(ring, { depth: 10, showHidden: true }),
      JSON.stringify(ring),
      String(ring),
    ]) {
      expect(text).not.toContain(k);
      expect(text).not.toContain(raw.toString("hex"));
    }
    expect(Object.keys(ring)).not.toContain("keys");
  });

  const secret = keyB64();
  const bad: Array<[string, string]> = [
    ["empty string", ""],
    ["only commas", " , "],
    ["missing id", secret],
    ["empty id", `:${secret}`],
    ["id 0", `0:${secret}`],
    ["id above 65535", `65536:${secret}`],
    ["non-numeric id", `a:${secret}`],
    ["negative id", `-1:${secret}`],
    ["fractional id", `1.5:${secret}`],
    ["duplicate id", `1:${secret},1:${keyB64()}`],
    ["empty entry between commas", `1:${secret},,2:${keyB64()}`],
    ["key too short (16 bytes)", `1:${randomBytes(16).toString("base64")}`],
    ["key too long (33 bytes)", `1:${randomBytes(33).toString("base64")}`],
    ["not base64", `1:${"!".repeat(44)}`],
    [
      "base64url alphabet",
      `1:${secret.replace(/\+/g, "-").replace(/\//g, "_").replace(/=$/, "")}`,
    ],
    ["missing padding", `1:${secret.slice(0, -1)}`],
  ];
  it.each(bad)(
    "rejects %s with VaultInputError, without echoing it",
    (_label, value) => {
      try {
        parseMasterKeyRing(value);
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(VaultInputError);
        expect((err as Error).message).toMatch(/^VAULT_MASTER_KEYS /);
        expect((err as Error).message).not.toContain(secret);
        if (value.trim())
          expect((err as Error).message).not.toContain(value.trim());
      }
    },
  );
});
