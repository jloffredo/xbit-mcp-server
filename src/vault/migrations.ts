import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RowDataPacket } from "mysql2/promise";
import { VaultSchemaError, VaultUnavailableError } from "./errors.js";

// Forward-only SQL migrations (SPEC-key-vault.md, "Migrations").
//
// MySQL DDL commits immediately and cannot be rolled back, so each file holds
// one DDL statement, and its version is recorded only after it succeeds.

/** `migrations/` at the package root, from both src/vault and dist/vault. */
export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(
  new URL("../../migrations/", import.meta.url),
);

const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;
const LOCK_PREFIX = "xbit_vault_migrate:";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Anything with mysql2's promise `query`: a Connection or a Pool. */
export interface Queryable {
  query<T extends RowDataPacket[]>(
    sql: string,
    values?: unknown[],
  ): Promise<[T, unknown]>;
}

/** Read and validate the migration files: NNNN_name.sql, versions 1..n with no gaps. */
export function listMigrations(dir: string): Migration[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (cause) {
    throw new VaultSchemaError("Migrations directory not found", { cause });
  }
  const migrations = entries
    .filter((f) => f.endsWith(".sql"))
    .map((name) => {
      const match = FILE_NAME.exec(name);
      if (!match) {
        throw new VaultSchemaError(
          `Migration file ${name} must be named NNNN_lowercase_name.sql`,
        );
      }
      const sql = readFileSync(join(dir, name), "utf8");
      if (sql.trim() === "") {
        throw new VaultSchemaError(`Migration file ${name} is empty`);
      }
      return { version: Number(match[1]), name, sql };
    })
    .sort((a, b) => a.version - b.version);

  if (migrations.length === 0) {
    throw new VaultSchemaError("No migrations found");
  }
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new VaultSchemaError(
        `Migration versions must run 1, 2, 3… with no gaps or repeats (problem at ${m.name})`,
      );
    }
  });
  return migrations;
}

async function scalar<T>(
  q: Queryable,
  sql: string,
  values: unknown[] = [],
): Promise<T> {
  const [rows] = await q.query<RowDataPacket[]>(sql, values);
  return rows[0]?.["v"] as T;
}

/**
 * Apply pending migrations under a per-database named lock, so concurrent
 * runs apply each file once. Returns the versions applied by this call.
 * `conn` must be one connection (the lock belongs to its session).
 */
export async function applyMigrations(
  conn: Queryable,
  dir: string,
  opts: { lockTimeoutSeconds?: number } = {},
): Promise<number[]> {
  const migrations = listMigrations(dir);
  const database = await scalar<string | null>(conn, "SELECT DATABASE() AS v");
  if (!database) throw new VaultSchemaError("No database selected");
  const lock = (LOCK_PREFIX + database).slice(0, 64);

  const granted = await scalar<number | null>(
    conn,
    "SELECT GET_LOCK(?, ?) AS v",
    [lock, opts.lockTimeoutSeconds ?? 30],
  );
  if (granted !== 1) {
    throw new VaultSchemaError(
      "Could not get the migration lock: another db:migrate is running",
    );
  }
  try {
    await conn.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version    INT UNSIGNED NOT NULL PRIMARY KEY,
         name       VARCHAR(255) NOT NULL,
         applied_at DATETIME(3)  NOT NULL
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    );
    const [rows] = await conn.query<RowDataPacket[]>(
      "SELECT version FROM schema_migrations",
    );
    const applied = new Set(rows.map((r) => Number(r["version"])));
    const latest = migrations.length;
    if ([...applied].some((v) => v > latest)) {
      throw new VaultSchemaError(
        `Vault database schema is newer than this build (version ${latest})`,
      );
    }

    const done: number[] = [];
    for (const m of migrations) {
      if (applied.has(m.version)) continue;
      try {
        await conn.query(m.sql);
      } catch (cause) {
        throw new VaultSchemaError(`Migration ${m.name} failed`, { cause });
      }
      await conn.query(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
        [m.version, m.name, new Date()],
      );
      done.push(m.version);
    }
    return done;
  } finally {
    await conn.query("SELECT RELEASE_LOCK(?) AS v", [lock]);
  }
}

/** Throw unless the database is at exactly the latest migration in `dir`. */
export async function assertSchemaCurrent(
  q: Queryable,
  dir: string,
): Promise<void> {
  const latest = listMigrations(dir).length;
  let current: number;
  try {
    current = Number(
      (await scalar<number | null>(
        q,
        "SELECT MAX(version) AS v FROM schema_migrations",
      )) ?? 0,
    );
  } catch (err) {
    if ((err as { code?: unknown }).code !== "ER_NO_SUCH_TABLE") {
      throw new VaultUnavailableError({ cause: err });
    }
    current = 0;
  }
  if (current < latest) {
    throw new VaultSchemaError(
      `Vault database schema is at version ${current} but this build needs ${latest}. Run npm run db:migrate.`,
    );
  }
  if (current > latest) {
    throw new VaultSchemaError(
      `Vault database schema (version ${current}) is newer than this build (version ${latest})`,
    );
  }
}
