import { createHash, randomBytes } from "node:crypto";

// Capability tokens (SPEC-key-vault.md, "Token"). The token is the secret part
// of a user's MCP URL. Only its SHA-256 is ever stored.

const PREFIX = "xbv1_";
const TOKEN_BYTES = 32;
const TOKEN_FORMAT = /^xbv1_[A-Za-z0-9_-]{43}$/;

/** `xbv1_` + base64url (unpadded) of 32 random bytes: 48 characters. */
export function generateToken(): string {
  return PREFIX + randomBytes(TOKEN_BYTES).toString("base64url");
}

/** SHA-256 of the token string, as 32 raw bytes (the stored lookup key). */
export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/** Cheap shape check, run before any hashing or DB lookup. */
export function isWellFormedToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_FORMAT.test(value);
}
