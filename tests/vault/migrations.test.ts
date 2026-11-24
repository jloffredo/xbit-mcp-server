import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  DEFAULT_MIGRATIONS_DIR,
  listMigrations,
} from "../../src/vault/migrations.js";
import { VaultSchemaError } from "../../src/vault/errors.js";

// The DB-facing parts are in tests/integration/migrations.test.ts.

const dirs: string[] = [];
afterAll(() =>
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true })),
);

function dirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "vault-migrations-test-"));
  dirs.push(dir);
  for (const [name, sql] of Object.entries(files)) {
    writeFileSync(join(dir, name), sql);
  }
  return dir;
}

describe("listMigrations", () => {
  it("finds the shipped migrations, in order", () => {
    const list = listMigrations(DEFAULT_MIGRATIONS_DIR);
    expect(list.map((m) => [m.version, m.name])).toEqual([
      [1, "0001_vault_entries.sql"],
      [2, "0002_vault_audit_events.sql"],
    ]);
    expect(list[0]!.sql).toMatch(/CREATE TABLE vault_entries/);
    expect(list[1]!.sql).toMatch(/CREATE TABLE vault_audit_events/);
  });

  it("sorts by version and ignores non-migration files", () => {
    const dir = dirWith({
      "0002_b.sql": "SELECT 2",
      "0001_a.sql": "SELECT 1",
      "README.md": "notes",
      ".DS_Store": "",
    });
    expect(listMigrations(dir).map((m) => m.version)).toEqual([1, 2]);
  });

  it.each([
    [
      "a gap in versions",
      { "0001_a.sql": "SELECT 1", "0003_c.sql": "SELECT 3" },
    ],
    [
      "a duplicate version",
      { "0001_a.sql": "SELECT 1", "0001_b.sql": "SELECT 1" },
    ],
    ["not starting at 1", { "0002_b.sql": "SELECT 2" }],
    ["a malformed name", { "0001_a.sql": "SELECT 1", "2_b.sql": "SELECT 2" }],
    ["an uppercase name", { "0001_Add.sql": "SELECT 1" }],
    ["an empty file", { "0001_a.sql": "  \n" }],
    ["no migrations at all", {}],
  ])("rejects %s", (_label, files) => {
    expect(() => listMigrations(dirWith(files))).toThrow(VaultSchemaError);
  });

  it("rejects a missing directory", () => {
    expect(() => listMigrations(join(tmpdir(), "no-such-vault-dir"))).toThrow(
      VaultSchemaError,
    );
  });
});
