import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/setup.ts"],
    // tests/tokens.test.ts reads styles.css?raw (U18, U19); Vitest empties
    // CSS modules unless they're included here.
    css: { include: [/styles\.css/] },
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/main.tsx"],
      // SPEC-portal-ui.md "Testing Strategy".
      thresholds: { lines: 90 },
    },
  },
});
