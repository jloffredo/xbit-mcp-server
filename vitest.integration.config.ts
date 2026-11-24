import { defineConfig } from "vitest/config";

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
  },
});
