#!/usr/bin/env node
import { runCli } from "./cli.js";
import { loadVaultPurgeConfig } from "./config.js";
import { purgeInactiveEntries } from "./maintenance.js";
import { createMysqlVaultStore } from "./mysql-store.js";

// `npm run vault:purge-inactive`: expire every entry unused for
// VAULT_INACTIVITY_DAYS (A12). Safe to re-run; meant for a daily cron job.
// Never reads the master keys.

runCli("vault:purge-inactive", async () => {
  const { db, inactivityDays } = loadVaultPurgeConfig();
  const store = await createMysqlVaultStore(db);
  try {
    const n = await purgeInactiveEntries({ store, inactivityDays });
    console.log(`purged ${n} inactive entries`);
  } finally {
    await store.close();
  }
});
