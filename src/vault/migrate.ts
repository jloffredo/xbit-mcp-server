#!/usr/bin/env node
import { ConfigError } from "../config.js";
import { loadVaultDbConfig } from "./config.js";
import { VaultSchemaError } from "./errors.js";
import { applyMigrations, DEFAULT_MIGRATIONS_DIR } from "./migrations.js";
import { createMigrationConnection } from "./mysql-connect.js";

// `npm run db:migrate`: apply pending vault migrations. Reads only VAULT_DB_*.
// Prints versions and error codes only: never the DB URL, host or credentials.

/** A driver error code like ER_ACCESS_DENIED_ERROR or ECONNREFUSED, if any. */
function codeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code)
    ? code
    : undefined;
}

async function main() {
  const db = loadVaultDbConfig();
  const conn = await createMigrationConnection(db);
  try {
    const applied = await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR);
    console.log(
      applied.length
        ? `Applied vault migrations: ${applied.join(", ")}`
        : "Vault schema is up to date",
    );
  } finally {
    await conn.end();
  }
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) {
    console.error(err.message);
  } else if (err instanceof VaultSchemaError) {
    const code = codeOf(err.cause);
    console.error(code ? `${err.message} (${code})` : err.message);
  } else {
    const code = codeOf(err);
    console.error(`db:migrate failed${code ? ` (${code})` : ""}`);
  }
  process.exitCode = 1;
});
