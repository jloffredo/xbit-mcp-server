#!/usr/bin/env node
import { runCli } from "./cli.js";
import { loadVaultConfig } from "./config.js";
import { rekeyEntries } from "./maintenance.js";
import { createMysqlVaultStore } from "./mysql-store.js";

// `npm run vault:rekey`: re-seal every entry with the active (first) key in
// VAULT_MASTER_KEYS (A9). Safe to re-run. Prints counts only.

runCli("vault:rekey", async () => {
  const config = loadVaultConfig();
  const store = await createMysqlVaultStore(config.db);
  try {
    const r = await rekeyEntries({ store, masterKeys: config.masterKeys });
    console.log(
      `re-encrypted ${r.reencrypted} entries with key ${config.masterKeys.activeId}; ` +
        `${r.changedConcurrently} changed concurrently; ` +
        `${r.undecryptable} could not be decrypted`,
    );
    if (r.changedConcurrently > 0) {
      console.log(
        "Some keys changed while rekeying. Re-run once every app instance uses the new VAULT_MASTER_KEYS.",
      );
    }
    if (r.undecryptable > 0) {
      console.error(
        `${r.undecryptable} entries could not be decrypted with VAULT_MASTER_KEYS. Do not remove any old key until they are resolved.`,
      );
      process.exitCode = 1;
    }
  } finally {
    await store.close();
  }
});
