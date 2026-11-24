// Vault error types. Every message is a fixed string chosen by vault code:
// never interpolate a token, token hash, API key, ciphertext, master key,
// DB URL or SQL parameter into one. Underlying errors go in `cause` only,
// which `String(err)` and `err.stack` do not include.

/** A caller passed a value the vault does not accept. */
export class VaultInputError extends Error {
  override name = "VaultInputError";
}

/** Stored key material failed authentication, or its master key is not in the ring. */
export class VaultIntegrityError extends Error {
  override name = "VaultIntegrityError";

  constructor(options?: { cause?: unknown }) {
    super("Vault entry failed integrity check", options);
  }
}

/** The vault's database could not be reached or a query failed. */
export class VaultUnavailableError extends Error {
  override name = "VaultUnavailableError";

  constructor(options?: { cause?: unknown }) {
    super("Vault storage is unavailable", options);
  }
}

/**
 * The database schema doesn't match this build, or a migration could not run.
 * Messages may name versions and migration file names, which are not secret.
 */
export class VaultSchemaError extends Error {
  override name = "VaultSchemaError";
}
