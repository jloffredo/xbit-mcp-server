import { readFileSync } from "node:fs";
import { createConnection, type ConnectionOptions } from "mysql2/promise";
import { describe, expect, inject, it } from "vitest";

// Proves the harness before anything depends on it (tasks/todo.md, Task 1):
// verified TLS works, and TLS-required connections fail closed.

function options(url: string, caPath: string): ConnectionOptions {
  return {
    uri: url,
    ssl: { ca: readFileSync(caPath), rejectUnauthorized: true },
    connectTimeout: 10_000,
  };
}

describe("integration harness: MySQL over verified TLS", () => {
  it("connects with the test CA and negotiates TLS", async () => {
    const conn = await createConnection(
      options(inject("vaultTestDbUrl"), inject("vaultTestCaPath")),
    );
    try {
      const [rows] = await conn.query("SHOW STATUS LIKE 'Ssl_version'");
      const version = (rows as Array<{ Value: string }>)[0]?.Value ?? "";
      expect(version).toMatch(/^TLSv1\.[23]$/);
    } finally {
      await conn.end();
    }
  });

  it("refuses a server whose certificate is not signed by the configured CA", async () => {
    await expect(
      createConnection(
        options(inject("vaultTestDbUrl"), inject("vaultTestOtherCaPath")),
      ),
    ).rejects.toThrow(/certificate/i);
  });

  it("refuses a server that does not offer TLS when TLS is required", async () => {
    await expect(
      createConnection(
        options(inject("vaultTestNoTlsDbUrl"), inject("vaultTestCaPath")),
      ),
    ).rejects.toThrow(/does not support secure connection/i);
  });

  it("the TLS server itself rejects plaintext clients", async () => {
    await expect(
      createConnection({
        uri: inject("vaultTestDbUrl"),
        connectTimeout: 10_000,
      }),
    ).rejects.toThrow(/insecure transport are prohibited/i);
  });
});
