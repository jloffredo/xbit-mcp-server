import { defineConfig } from "vitest/config";
import { VAULT_DB_FILES } from "./vitest.config.js";

// `npm run test:integration`: needs Docker. Starts compose.test.yaml once for
// the whole run (see tests/integration/global-setup.ts).
export default defineConfig({
  test: {
    include: ["tests/integration/**/*.test.ts"],
    globalSetup: ["tests/integration/global-setup.ts"],
    // Files share one database, so run them one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // With --coverage: the vault files only these tests can exercise.
    coverage: {
      provider: "v8",
      include: [VAULT_DB_FILES],
      thresholds: { [VAULT_DB_FILES]: { lines: 90 } },
    },
  },
});
