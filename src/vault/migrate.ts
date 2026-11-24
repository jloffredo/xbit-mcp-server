#!/usr/bin/env node
import { runCli } from "./cli.js";
import { loadVaultDbConfig } from "./config.js";
import { applyMigrations, DEFAULT_MIGRATIONS_DIR } from "./migrations.js";
import { createMigrationConnection } from "./mysql-connect.js";

// `npm run db:migrate`: apply pending vault migrations. Reads only VAULT_DB_*.

runCli("db:migrate", async () => {
  const conn = await createMigrationConnection(loadVaultDbConfig());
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
});
