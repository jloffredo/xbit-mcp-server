import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateToken,
  hashToken,
  isWellFormedToken,
} from "../../src/vault/token.js";

describe("generateToken", () => {
  it("is xbv1_ + 43 base64url characters (48 total)", () => {
    const token = generateToken();
    expect(token).toHaveLength(48);
    expect(token).toMatch(/^xbv1_[A-Za-z0-9_-]{43}$/);
    expect(isWellFormedToken(token)).toBe(true);
  });

  it("encodes 32 random bytes", () => {
    const body = generateToken().slice("xbv1_".length);
    expect(Buffer.from(body, "base64url")).toHaveLength(32);
  });

  it("does not repeat across 10,000 tokens", () => {
    const tokens = new Set(Array.from({ length: 10_000 }, generateToken));
    expect(tokens.size).toBe(10_000);
  });
});

describe("hashToken", () => {
  it("is the 32-byte SHA-256 of the token string, deterministic", () => {
    const token = generateToken();
    const hash = hashToken(token);
    expect(Buffer.isBuffer(hash)).toBe(true);
    expect(hash).toHaveLength(32);
    expect(hash.equals(hashToken(token))).toBe(true);
    expect(hash.equals(createHash("sha256").update(token).digest())).toBe(true);
  });

  it("differs for different tokens", () => {
    expect(hashToken(generateToken()).equals(hashToken(generateToken()))).toBe(
      false,
    );
  });
});

describe("isWellFormedToken", () => {
  const good = generateToken();
  it.each([
    ["empty", ""],
    ["prefix only", "xbv1_"],
    ["wrong prefix", good.replace("xbv1_", "xbv2_")],
    ["uppercase prefix", good.replace("xbv1_", "XBV1_")],
    ["one char short", good.slice(0, -1)],
    ["one char long", `${good}A`],
    ["standard base64 chars", `xbv1_${"+".repeat(43)}`],
    ["padding", `xbv1_${"A".repeat(42)}=`],
    ["leading space", ` ${good}`],
    ["trailing newline", `${good}\n`],
    ["url-encoded", encodeURIComponent(`xbv1_${"/".repeat(43)}`)],
  ])("rejects %s", (_label, value) => {
    expect(isWellFormedToken(value)).toBe(false);
  });

  it.each([null, undefined, 42, {}, [good]])(
    "rejects non-string %j",
    (value) => {
      expect(isWellFormedToken(value)).toBe(false);
    },
  );
});
