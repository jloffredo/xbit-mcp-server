import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Connection, RowDataPacket } from "mysql2/promise";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { VaultSchemaError } from "../../src/vault/errors.js";
import {
  applyMigrations,
  assertSchemaCurrent,
  DEFAULT_MIGRATIONS_DIR,
} from "../../src/vault/migrations.js";
import { createVaultPool } from "../../src/vault/mysql-connect.js";
import { freshDatabase, testDbConfig } from "./db.js";

type Fresh = Awaited<ReturnType<typeof freshDatabase>>;

const tmpDirs: string[] = [];
/** A migrations dir holding the first `count` shipped files, plus extras. */
function migrationsDir(count: number, extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "vault-mig-"));
  tmpDirs.push(dir);
  const shipped = ["0001_vault_entries.sql", "0002_vault_audit_events.sql"];
  for (const name of shipped.slice(0, count)) {
    copyFileSync(join(DEFAULT_MIGRATIONS_DIR, name), join(dir, name));
  }
  for (const [name, sql] of Object.entries(extra)) {
    writeFileSync(join(dir, name), sql);
  }
  return dir;
}

async function rows<T>(conn: Connection, sql: string, params: unknown[] = []) {
  const [result] = await conn.query<RowDataPacket[]>(sql, params);
  return result as T[];
}

describe("migrations against MySQL 8.4", () => {
  let db: Fresh;
  let conn: Connection;

  beforeEach(async () => {
    db = await freshDatabase();
    conn = await db.connect({ multipleStatements: true });
  });

  afterEach(async () => {
    await conn.end();
    await db.drop();
    tmpDirs
      .splice(0)
      .forEach((d) => rmSync(d, { recursive: true, force: true }));
  });

  it("creates both tables on an empty database, then is a no-op", async () => {
    expect(await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR)).toEqual([1, 2]);

    const tables = await rows<{ t: string }>(
      conn,
      "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY t",
    );
    expect(tables.map((r) => r.t)).toEqual([
      "schema_migrations",
      "vault_audit_events",
      "vault_entries",
    ]);
    const versions = await rows<{ version: number }>(
      conn,
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    expect(versions.map((r) => r.version)).toEqual([1, 2]);

    expect(await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR)).toEqual([]);
  });

  it("creates vault_entries exactly as the spec defines it", async () => {
    await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR);
    const columns = await rows<{ c: string; type: string; nullable: string }>(
      conn,
      `SELECT column_name AS c, column_type AS type, is_nullable AS nullable
         FROM information_schema.columns
        WHERE table_schema = DATABASE() AND table_name = 'vault_entries'
        ORDER BY ordinal_position`,
    );
    expect(columns.map((r) => [r.c, r.type, r.nullable])).toEqual([
      ["id", "bigint unsigned", "NO"],
      ["dcm_user_id", "int unsigned", "NO"],
      ["token_hash", "binary(32)", "NO"],
      ["key_ciphertext", "varbinary(2048)", "NO"],
      ["key_iv", "binary(12)", "NO"],
      ["key_tag", "binary(16)", "NO"],
      ["master_key_id", "smallint unsigned", "NO"],
      ["created_at", "datetime(3)", "NO"],
      ["key_updated_at", "datetime(3)", "NO"],
      ["token_issued_at", "datetime(3)", "NO"],
      ["last_used_at", "datetime(3)", "YES"],
    ]);
    const unique = await rows<{ idx: string; col: string }>(
      conn,
      `SELECT index_name AS idx, column_name AS col FROM information_schema.statistics
        WHERE table_schema = DATABASE() AND table_name = 'vault_entries'
          AND non_unique = 0 ORDER BY idx`,
    );
    expect(unique.map((r) => [r.idx, r.col])).toEqual([
      ["PRIMARY", "id"],
      ["uq_vault_dcm_user", "dcm_user_id"],
      ["uq_vault_token_hash", "token_hash"],
    ]);
  });

  it("creates vault_audit_events with no foreign key to vault_entries", async () => {
    await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR);
    const columns = await rows<{ c: string; type: string }>(
      conn,
      `SELECT column_name AS c, column_type AS type FROM information_schema.columns
        WHERE table_schema = DATABASE() AND table_name = 'vault_audit_events'
        ORDER BY ordinal_position`,
    );
    expect(columns.map((r) => [r.c, r.type])).toEqual([
      ["id", "bigint unsigned"],
      ["dcm_user_id", "int unsigned"],
      [
        "event",
        "enum('created','key_replaced','token_reissued','revoked','expired')",
      ],
      ["occurred_at", "datetime(3)"],
    ]);
    const fks = await rows(
      conn,
      `SELECT 1 FROM information_schema.referential_constraints
        WHERE constraint_schema = DATABASE()`,
    );
    expect(fks).toEqual([]);
  });

  it("applies only what is pending", async () => {
    expect(await applyMigrations(conn, migrationsDir(1))).toEqual([1]);
    expect(await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR)).toEqual([2]);
  });

  it("two concurrent runs apply each migration exactly once", async () => {
    const other = await db.connect({ multipleStatements: true });
    try {
      const [a, b] = await Promise.all([
        applyMigrations(conn, DEFAULT_MIGRATIONS_DIR),
        applyMigrations(other, DEFAULT_MIGRATIONS_DIR),
      ]);
      expect([...a, ...b].sort()).toEqual([1, 2]);
      const versions = await rows<{ version: number }>(
        conn,
        "SELECT version FROM schema_migrations ORDER BY version",
      );
      expect(versions.map((r) => r.version)).toEqual([1, 2]);
    } finally {
      await other.end();
    }
  });

  it("does not record a migration that fails, and releases the lock", async () => {
    const dir = migrationsDir(2, {
      "0003_broken.sql": "ALTER TABLE no_such_table ADD COLUMN x INT",
    });
    const err = await applyMigrations(conn, dir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VaultSchemaError);
    expect((err as Error).message).toBe("Migration 0003_broken.sql failed");
    expect((err as Error & { cause: { code: string } }).cause.code).toBe(
      "ER_NO_SUCH_TABLE",
    );
    const versions = await rows<{ version: number }>(
      conn,
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    expect(versions.map((r) => r.version)).toEqual([1, 2]);

    // The lock was released: another session gets it immediately.
    const other = await db.connect({ multipleStatements: true });
    try {
      const started = Date.now();
      await expect(
        applyMigrations(other, dir, { lockTimeoutSeconds: 2 }),
      ).rejects.toThrow(/Migration 0003_broken\.sql failed/);
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      await other.end();
    }
  });

  it("fails with a VaultSchemaError when the lock is held elsewhere", async () => {
    const holder = await db.connect();
    try {
      const [lockName] = await rows<{ n: string }>(
        holder,
        "SELECT CONCAT('xbit_vault_migrate:', DATABASE()) AS n",
      );
      await holder.query("SELECT GET_LOCK(?, 0)", [lockName!.n]);
      await expect(
        applyMigrations(conn, DEFAULT_MIGRATIONS_DIR, {
          lockTimeoutSeconds: 1,
        }),
      ).rejects.toThrow(VaultSchemaError);
    } finally {
      await holder.end();
    }
  });

  describe("assertSchemaCurrent", () => {
    it("fails on an empty database, telling the operator to run db:migrate", async () => {
      await expect(
        assertSchemaCurrent(conn, DEFAULT_MIGRATIONS_DIR),
      ).rejects.toThrow(/npm run db:migrate/);
    });

    it("fails while a migration is pending", async () => {
      await applyMigrations(conn, migrationsDir(1));
      const err = await assertSchemaCurrent(conn, DEFAULT_MIGRATIONS_DIR).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(VaultSchemaError);
      expect((err as Error).message).toMatch(/npm run db:migrate/);
    });

    it("passes when everything is applied", async () => {
      await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR);
      await expect(
        assertSchemaCurrent(conn, DEFAULT_MIGRATIONS_DIR),
      ).resolves.toBeUndefined();
    });

    it("fails when the database is newer than this build", async () => {
      await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR);
      await expect(assertSchemaCurrent(conn, migrationsDir(1))).rejects.toThrow(
        /newer than this build/,
      );
    });
  });
});

describe("the shared test database (migrated by global-setup as the vault user)", () => {
  it("is current, checked through the app's pool", async () => {
    const pool = createVaultPool(testDbConfig());
    try {
      await expect(
        assertSchemaCurrent(pool, DEFAULT_MIGRATIONS_DIR),
      ).resolves.toBeUndefined();
      // The app pool talks TLS and never allows multiple statements.
      const [status] = await pool.query<RowDataPacket[]>(
        "SHOW STATUS LIKE 'Ssl_version'",
      );
      expect(status[0]?.Value).toMatch(/^TLSv1\.[23]$/);
      await expect(pool.query("SELECT 1; SELECT 2")).rejects.toThrow();
    } finally {
      await pool.end();
    }
  });
});

describe("the db:migrate command", () => {
  const run = (env: Record<string, string>) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve) => {
        const child = spawn(
          process.execPath,
          ["--import", "tsx", "src/vault/migrate.ts"],
          { env: { PATH: process.env.PATH ?? "", ...env } },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d));
        child.stderr.on("data", (d: Buffer) => (stderr += d));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      },
    );

  it("migrates a fresh database, then reports it up to date; prints no secrets", async () => {
    const db = await freshDatabase();
    try {
      const url = `mysql://${db.config.user}:${encodeURIComponent(db.config.password)}@${db.config.host}:${db.config.port}/${db.config.database}`;
      const env = {
        VAULT_DB_URL: url,
        VAULT_DB_TLS_CA: inject("vaultTestCaPath"),
      };
      const first = await run(env);
      expect(first).toMatchObject({ code: 0, stderr: "" });
      expect(first.stdout.trim()).toBe("Applied vault migrations: 1, 2");

      const second = await run(env);
      expect(second).toMatchObject({ code: 0, stderr: "" });
      expect(second.stdout.trim()).toBe("Vault schema is up to date");

      for (const out of [first, second]) {
        const text = out.stdout + out.stderr;
        expect(text).not.toContain(db.config.password);
        expect(text).not.toContain(String(db.config.port));
      }
    } finally {
      await db.drop();
    }
  });

  it("does not need VAULT_MASTER_KEYS", async () => {
    const db = await freshDatabase();
    try {
      const result = await run({
        VAULT_DB_URL: `mysql://${db.config.user}:${encodeURIComponent(db.config.password)}@${db.config.host}:${db.config.port}/${db.config.database}`,
        VAULT_DB_TLS_CA: inject("vaultTestCaPath"),
      });
      expect(result.code).toBe(0);
    } finally {
      await db.drop();
    }
  });

  it("fails with exit 1 and only an error code when it cannot log in", async () => {
    const url = new URL(inject("vaultTestDbUrl"));
    url.password = "wrong-password-CANARY";
    const result = await run({
      VAULT_DB_URL: url.toString(),
      VAULT_DB_TLS_CA: inject("vaultTestCaPath"),
    });
    expect(result.code).toBe(1);
    expect(result.stderr.trim()).toBe(
      "db:migrate failed (ER_ACCESS_DENIED_ERROR)",
    );
    expect(result.stdout + result.stderr).not.toContain("CANARY");
  });

  it("fails with exit 1 and the config message when env is missing", async () => {
    const result = await run({});
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("VAULT_DB_URL is required");
    expect(result.stderr).not.toContain("VAULT_MASTER_KEYS");
  });
});
