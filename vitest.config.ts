import { defineConfig } from "vitest/config";

/** Vault files that need MySQL; their threshold lives in vitest.integration.config.ts. */
export const VAULT_DB_FILES =
  "src/vault/{mysql-store,mysql-connect,migrations}.ts";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Needs Docker; run with `npm run test:integration`.
    exclude: ["tests/integration/**", "**/node_modules/**"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // Entrypoints. The vault commands run as child processes in
      // tests/integration/commands.test.ts and migrations.test.ts, where v8
      // coverage can't see them.
      exclude: [
        "src/index.ts",
        "src/http/main.ts",
        "src/vault/{migrate,rekey,purge-inactive}.ts",
      ],
      // SPEC.md, SPEC-key-vault.md, SPEC-http-transport.md and SPEC-portal-api.md "Testing Strategy": >= 90% lines.
      thresholds: {
        "src/dcm-client.ts": { lines: 90 },
        "src/tools/**": { lines: 90 },
        // SPEC-http-transport.md Success Criterion 1 (main.ts excluded above).
        "src/http/**": { lines: 90 },
        // SPEC-portal-api.md "Testing Strategy".
        "src/portal-api/**": { lines: 90 },
        "src/vault/!(mysql-store|mysql-connect|migrations).ts": { lines: 90 },
      },
    },
  },
});
