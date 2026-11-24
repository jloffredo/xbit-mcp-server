import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import mysql, { type Connection } from "mysql2/promise";
import { inject } from "vitest";
import type { VaultDbConfig } from "../../src/vault/config.js";

// Helpers for integration tests. Connection details come from global-setup.ts.

/** Vault DB settings for the shared test database, as the `vault` user. */
export function testDbConfig(): VaultDbConfig {
  const url = new URL(inject("vaultTestDbUrl"));
  return {
    host: url.hostname,
    port: Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.slice(1),
    tls: { mode: "required", ca: readFileSync(inject("vaultTestCaPath")) },
    poolSize: 5,
  };
}

/**
 * A brand-new, empty database (created as root) for tests that need to start
 * from nothing. Call `drop()` when done.
 */
export async function freshDatabase(): Promise<{
  config: VaultDbConfig;
  connect: (opts?: { multipleStatements?: boolean }) => Promise<Connection>;
  drop: () => Promise<void>;
}> {
  const root = new URL(inject("vaultTestRootUrl"));
  const ca = readFileSync(inject("vaultTestCaPath"));
  const database = `vault_t_${randomBytes(6).toString("hex")}`;
  const config: VaultDbConfig = {
    host: root.hostname,
    port: Number(root.port),
    user: decodeURIComponent(root.username),
    password: decodeURIComponent(root.password),
    database,
    tls: { mode: "required", ca },
    poolSize: 5,
  };
  const admin = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    ssl: { ca, rejectUnauthorized: true },
  });
  await admin.query(`CREATE DATABASE \`${database}\``);
  await admin.end();

  const connect = (opts: { multipleStatements?: boolean } = {}) =>
    mysql.createConnection({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database,
      ssl: { ca, rejectUnauthorized: true },
      multipleStatements: opts.multipleStatements ?? false,
    });

  return {
    config,
    connect,
    drop: async () => {
      const c = await mysql.createConnection({
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        ssl: { ca, rejectUnauthorized: true },
      });
      await c.query(`DROP DATABASE IF EXISTS \`${database}\``);
      await c.end();
    },
  };
}
