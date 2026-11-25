#!/usr/bin/env node
import { ConfigError } from "../config.js";
import {
  createKeyVault,
  createMysqlVaultStore,
  VaultSchemaError,
  VaultUnavailableError,
} from "../vault/index.js";
import { createHttpApp } from "./app.js";
import { loadHttpConfig } from "./config.js";
import { serve } from "./serve.js";

// The multi-user HTTP server (SPEC-http-transport.md). `node dist/index.js`
// (stdio) is separate and unchanged. Startup failures print only messages we
// wrote, an error name and a well-formed error code: never a URL, host,
// credential, key or token.

async function main() {
  const config = loadHttpConfig();
  const store = await createMysqlVaultStore(config.vault.db);
  const vault = createKeyVault({
    store,
    masterKeys: config.vault.masterKeys,
    inactivityDays: config.vault.inactivityDays,
  });
  const app = createHttpApp({ vault, dcm: config.dcm, config: config.app });

  const running = await serve({ app, vault, ...config.listen }).catch(
    async (err: unknown) => {
      await vault.close().catch(() => {});
      throw err;
    },
  );

  const shutdown = () => {
    running.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

function describeStartupFailure(err: unknown): string {
  if (err instanceof ConfigError || err instanceof VaultSchemaError) {
    return err.message;
  }
  const source = err instanceof Error ? (err.cause ?? err) : err;
  const raw = (source as { code?: unknown } | null)?.code;
  const code =
    typeof raw === "string" && /^[A-Z0-9_]+$/.test(raw) ? ` (${raw})` : "";
  if (err instanceof VaultUnavailableError) {
    return `xbit-mcp-server (HTTP) failed to start: vault storage is unavailable${code}`;
  }
  const name = err instanceof Error ? err.name : "unknown error";
  return `xbit-mcp-server (HTTP) failed to start: ${name}${code}`;
}

main().catch((err: unknown) => {
  console.error(describeStartupFailure(err));
  process.exit(1);
});
