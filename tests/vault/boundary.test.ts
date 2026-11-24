import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Import boundary (SPEC-key-vault.md, Success Criterion 7): code outside
// src/vault/ reaches the vault only through src/vault/index.ts.

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");
const VAULT = join(SRC, "vault");
const ENTRY = join(VAULT, "index.js");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const path = join(dir, d.name);
    if (d.isDirectory()) return sourceFiles(path);
    return /\.(c|m)?tsx?$/.test(d.name) ? [path] : [];
  });
}

/** Static imports, re-exports, `import type`, and dynamic import("…"). */
function importSpecifiers(source: string): string[] {
  const pattern =
    /\b(?:import|export)\b[^"'`;]*?\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']|\bimport\s+["']([^"']+)["']/g;
  return [...source.matchAll(pattern)].map((m) => (m[1] ?? m[2] ?? m[3])!);
}

/** Why `specifier`, imported from `file`, breaks the boundary, or null. */
function violation(file: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null; // packages
  const target = resolve(dirname(file), specifier).replace(/\.ts$/, ".js");
  const inVault = target === VAULT || target.startsWith(VAULT + sep);
  if (!inVault || target === ENTRY) return null;
  return `${relative(SRC, file)} imports "${specifier}"`;
}

describe("vault import boundary", () => {
  it("nothing outside src/vault imports vault internals", () => {
    const problems = sourceFiles(SRC)
      .filter((f) => !f.startsWith(VAULT + sep))
      .flatMap((f) =>
        importSpecifiers(readFileSync(f, "utf8"))
          .map((s) => violation(f, s))
          .filter((v): v is string => v !== null),
      );
    expect(problems).toEqual([]);
  });

  describe("the checker itself", () => {
    const from = join(SRC, "server.ts");

    it.each([
      `import { open } from "./vault/crypto.js";`,
      `import type { VaultRow } from "./vault/store.js";`,
      `export { seal } from "./vault/crypto.js";`,
      `export * from "./vault/mysql-store.js";`,
      `const m = await import("./vault/token.js");`,
      `import "./vault/migrate.js";`,
      `import {\n  a,\n  b,\n} from "./vault/config.js";`,
      `import x from "./vault/crypto";`,
      `import x from "./vault/crypto.ts";`,
      `import x from "./tools/../vault/crypto.js";`,
      `import x from "./vault";`,
    ])("flags %s", (code) => {
      const found = importSpecifiers(code).map((s) => violation(from, s));
      expect(found.filter(Boolean)).toHaveLength(1);
    });

    it.each([
      `import { createKeyVault } from "./vault/index.js";`,
      `import type { KeyVault } from "./vault/index.js";`,
      `import { z } from "zod";`,
      `import { loadConfig } from "./config.js";`,
      `import x from "./vaulted/thing.js";`,
    ])("allows %s", (code) => {
      const found = importSpecifiers(code).map((s) => violation(from, s));
      expect(found.filter(Boolean)).toEqual([]);
    });
  });
});
