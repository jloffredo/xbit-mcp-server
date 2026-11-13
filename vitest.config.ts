import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/index.ts"],
      // SPEC.md "Testing Strategy": >= 90% lines on the client and tools.
      thresholds: {
        "src/dcm-client.ts": { lines: 90 },
        "src/tools/**": { lines: 90 },
      },
    },
  },
});
