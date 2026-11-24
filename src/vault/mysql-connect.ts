import mysql, {
  type Connection,
  type ConnectionOptions,
  type Pool,
} from "mysql2/promise";
import type { VaultDbConfig } from "./config.js";

// The only place that turns VaultDbConfig into mysql2 options.

function baseOptions(db: VaultDbConfig): ConnectionOptions {
  return {
    host: db.host,
    port: db.port,
    user: db.user,
    password: db.password,
    database: db.database,
    // With TLS on, the server certificate is always verified.
    ssl:
      db.tls.mode === "required"
        ? {
            rejectUnauthorized: true,
            minVersion: "TLSv1.2",
            ...(db.tls.ca ? { ca: db.tls.ca } : {}),
          }
        : undefined,
    // All timestamps are UTC (SPEC-key-vault.md, "Schema").
    timezone: "Z",
    dateStrings: false,
    supportBigNumbers: true,
    bigNumberStrings: false,
    connectTimeout: 10_000,
  };
}

/** The app's pool. Never allows multiple statements per query. */
export function createVaultPool(db: VaultDbConfig): Pool {
  return mysql.createPool({
    ...baseOptions(db),
    multipleStatements: false,
    connectionLimit: db.poolSize,
    waitForConnections: true,
  });
}

/** A single connection for db:migrate, the only one allowed multiple statements. */
export function createMigrationConnection(
  db: VaultDbConfig,
): Promise<Connection> {
  return mysql.createConnection({
    ...baseOptions(db),
    multipleStatements: true,
  });
}
