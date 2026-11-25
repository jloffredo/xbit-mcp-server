import { spawn } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// SPEC-http-transport.md Success Criterion 4: stdio still starts with only
// the v1 variables. No VAULT_*, HTTP_* or PUBLIC_BASE_URL is needed.

const root = join(import.meta.dirname, "../..");

describe("stdio mode is unchanged", () => {
  it("starts with only DCM_BASE_URL and DCM_API_KEY", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: root,
      env: {
        PATH: process.env.PATH ?? "",
        DCM_BASE_URL: "https://dcm.example.org",
        DCM_API_KEY: "stdio-key",
      },
    });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d));
    try {
      await expect
        .poll(() => stderr, { timeout: 15_000 })
        .toContain("xbit-mcp-server running on stdio");
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill("SIGKILL");
    }
  }, 20_000);
});
