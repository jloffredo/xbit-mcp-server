import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ConfigError } from "../../src/config.js";
import { loadHttpConfig } from "../../src/http/config.js";

const CANARY = "CANARY-value-9f3";
const base = {
  PUBLIC_BASE_URL: "https://mcp.example.org",
  DCM_BASE_URL: "https://dcm.example.org",
  VAULT_DB_URL: "mysql://vault:pw@db.internal:3306/xbit_vault",
  VAULT_MASTER_KEYS: `1:${randomBytes(32).toString("base64")}`,
};

const dir = mkdtempSync(join(tmpdir(), "http-config-test-"));
const uiDir = join(dir, "ui");
mkdirSync(uiDir);
writeFileSync(join(uiDir, "index.html"), "<!doctype html>");
const emptyDir = join(dir, "empty");
mkdirSync(emptyDir);
const bangDir = join(dir, "!ui");
mkdirSync(bangDir);
writeFileSync(join(bangDir, "index.html"), "<!doctype html>");
const headDir = join(dir, "with-head");
mkdirSync(headDir);
writeFileSync(
  join(headDir, "index.html"),
  "<!doctype html><html><head></head><body></body></html>",
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function errorText(env: Record<string, string | undefined>): string {
  try {
    loadHttpConfig(env);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as Error).message;
  }
  throw new Error("expected loadHttpConfig to throw");
}

describe("loadHttpConfig", () => {
  it("applies the defaults", () => {
    const config = loadHttpConfig(base);
    expect(config.app).toEqual({
      publicBaseUrl: "https://mcp.example.org",
      trustProxy: "loopback",
      rateLimitPerToken: 120,
      notFoundLimitPerIp: 20,
    });
    expect(config.listen).toEqual({ host: "127.0.0.1", port: 3000 });
    expect(config.dcm).toEqual({
      baseUrl: "https://dcm.example.org",
      timeoutMs: 30000,
    });
    expect(config.vault.inactivityDays).toBe(180);
  });

  it("reads overrides", () => {
    const config = loadHttpConfig({
      ...base,
      PUBLIC_BASE_URL: "https://mcp.example.org:8443/",
      HTTP_HOST: "10.0.0.5",
      HTTP_PORT: "8080",
      HTTP_TRUST_PROXY: "2",
      HTTP_RATE_LIMIT_PER_TOKEN: "300",
      HTTP_NOT_FOUND_LIMIT_PER_IP: "5",
      PORTAL_UI_DIR: uiDir,
      DCM_TIMEOUT_MS: "5000",
    });
    expect(config.app).toEqual({
      publicBaseUrl: "https://mcp.example.org:8443",
      trustProxy: 2,
      rateLimitPerToken: 300,
      notFoundLimitPerIp: 5,
      portalUiDir: uiDir,
    });
    expect(config.listen).toEqual({ host: "10.0.0.5", port: 8080 });
    expect(config.dcm.timeoutMs).toBe(5000);
  });

  describe("PUBLIC_BASE_URL", () => {
    it.each([
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "https://mcp.example.org/",
    ])("accepts %s", (value) => {
      expect(() =>
        loadHttpConfig({ ...base, PUBLIC_BASE_URL: value }),
      ).not.toThrow();
    });

    it.each([
      ["http on a public host", "http://mcp.example.org"],
      ["a path", "https://mcp.example.org/mcp"],
      ["a query", "https://mcp.example.org/?a=1"],
      ["a fragment", "https://mcp.example.org/#x"],
      ["credentials", "https://u:p@mcp.example.org"],
      ["another scheme", "ftp://mcp.example.org"],
      ["not a URL", "mcp.example.org"],
    ])("rejects %s", (_name, value) => {
      expect(errorText({ ...base, PUBLIC_BASE_URL: value })).toContain(
        "PUBLIC_BASE_URL",
      );
    });

    it("is required", () => {
      expect(errorText({ ...base, PUBLIC_BASE_URL: undefined })).toContain(
        "PUBLIC_BASE_URL is required",
      );
    });
  });

  describe("HTTP_TRUST_PROXY", () => {
    it.each([
      ["loopback", "loopback"],
      ["0", 0],
      ["3", 3],
      ["10.0.0.0/8", "10.0.0.0/8"],
      [
        "10.0.0.1, 192.168.0.0/16, ::1, fd00::/8",
        "10.0.0.1,192.168.0.0/16,::1,fd00::/8",
      ],
      ["loopback, 10.0.0.0/8", "loopback,10.0.0.0/8"],
    ])("accepts %j", (value, expected) => {
      expect(
        loadHttpConfig({ ...base, HTTP_TRUST_PROXY: value }).app.trustProxy,
      ).toEqual(expected);
    });

    it.each([
      "true",
      "",
      "10.0.0.0/33",
      "10.0.0.300",
      "fd00::/129",
      "everyone",
    ])("rejects %j", (value) => {
      expect(errorText({ ...base, HTTP_TRUST_PROXY: value })).toContain(
        "HTTP_TRUST_PROXY",
      );
    });
  });

  it.each([
    ["HTTP_PORT", "0"],
    ["HTTP_PORT", "65536"],
    ["HTTP_PORT", "80a"],
    ["HTTP_HOST", ""],
    ["HTTP_HOST", "bad host"],
    ["HTTP_RATE_LIMIT_PER_TOKEN", "0"],
    ["HTTP_RATE_LIMIT_PER_TOKEN", "1.5"],
    ["HTTP_NOT_FOUND_LIMIT_PER_IP", "-1"],
    ["PORTAL_UI_DIR", join(dir, "missing")],
    ["PORTAL_UI_DIR", emptyDir],
    ["PORTAL_UI_DIR", join(uiDir, "index.html")],
  ])("rejects invalid %s=%j", (name, value) => {
    expect(errorText({ ...base, [name]: value })).toContain(name);
  });

  it("accepts any valid value, including a path starting with '!'", () => {
    expect(
      loadHttpConfig({ ...base, PORTAL_UI_DIR: bangDir }).app.portalUiDir,
    ).toBe(bangDir);
  });

  describe("X15: PORTAL_NOTICE", () => {
    it("is unset by default", () => {
      expect(
        loadHttpConfig({ ...base, PORTAL_UI_DIR: headDir }).app,
      ).not.toHaveProperty("portalNotice");
    });

    it("accepts sandbox-demo with a UI whose index.html has </head>", () => {
      expect(
        loadHttpConfig({
          ...base,
          PORTAL_UI_DIR: headDir,
          PORTAL_NOTICE: "sandbox-demo",
        }).app.portalNotice,
      ).toBe("sandbox-demo");
    });

    it.each([["Sandbox-Demo"], ["sandbox-demo "], [""], ["free text"]])(
      "rejects %j without echoing it",
      (value) => {
        const text = errorText({
          ...base,
          PORTAL_UI_DIR: headDir,
          PORTAL_NOTICE: value,
        });
        expect(text).toContain("- PORTAL_NOTICE must be one of: sandbox-demo");
        if (value) expect(text).not.toContain(value);
      },
    );

    it("never echoes an unknown value", () => {
      const text = errorText({
        ...base,
        PORTAL_UI_DIR: headDir,
        PORTAL_NOTICE: CANARY,
      });
      expect(text).toContain("- PORTAL_NOTICE ");
      expect(text).not.toContain(CANARY);
    });

    it("requires PORTAL_UI_DIR", () => {
      expect(errorText({ ...base, PORTAL_NOTICE: "sandbox-demo" })).toContain(
        "- PORTAL_NOTICE requires PORTAL_UI_DIR",
      );
    });

    it("requires a </head> in index.html, so startup fails before the vault", () => {
      expect(
        errorText({
          ...base,
          PORTAL_UI_DIR: uiDir,
          PORTAL_NOTICE: "sandbox-demo",
        }),
      ).toContain("- PORTAL_NOTICE needs an index.html with a </head> tag");
    });
  });

  it("H18: rejects DCM_API_KEY in HTTP mode, even when empty", () => {
    for (const value of ["some-key", ""]) {
      expect(errorText({ ...base, DCM_API_KEY: value })).toContain(
        "DCM_API_KEY must not be set in HTTP mode",
      );
    }
  });

  it("names every bad variable across DCM, vault and HTTP settings in one error", () => {
    const text = errorText({
      PUBLIC_BASE_URL: "http://mcp.example.org",
      HTTP_PORT: "nope",
      DCM_API_KEY: "k",
    });
    for (const name of [
      "PUBLIC_BASE_URL",
      "HTTP_PORT",
      "DCM_API_KEY",
      "DCM_BASE_URL",
      "VAULT_DB_URL",
      "VAULT_MASTER_KEYS",
    ]) {
      expect(text).toContain(name);
    }
  });

  it("never echoes env values", () => {
    const text = errorText({
      PUBLIC_BASE_URL: `https://${CANARY}.example/${CANARY}`,
      HTTP_HOST: `${CANARY} x`,
      HTTP_PORT: CANARY,
      HTTP_TRUST_PROXY: CANARY,
      HTTP_RATE_LIMIT_PER_TOKEN: CANARY,
      HTTP_NOT_FOUND_LIMIT_PER_IP: CANARY,
      PORTAL_UI_DIR: `/${CANARY}`,
      DCM_API_KEY: CANARY,
      DCM_BASE_URL: CANARY,
      VAULT_DB_URL: CANARY,
      VAULT_MASTER_KEYS: CANARY,
    });
    expect(text).not.toContain(CANARY);
  });
});

describe("loadHttpConfig: portal-api settings (SPEC-portal-api P14)", () => {
  it("P14: defaults to 10 requests per minute and 5 rejected keys per IP", () => {
    expect(loadHttpConfig(base).portal).toEqual({
      rateLimitPerIp: 10,
      keyRejectLimitPerIp: 5,
    });
  });

  it("P14: reads overrides at the edges of their ranges", () => {
    expect(
      loadHttpConfig({
        ...base,
        PORTAL_RATE_LIMIT_PER_IP: "10000",
        PORTAL_KEY_REJECT_LIMIT_PER_IP: "1",
      }).portal,
    ).toEqual({ rateLimitPerIp: 10000, keyRejectLimitPerIp: 1 });
  });

  it.each([
    ["PORTAL_RATE_LIMIT_PER_IP", "0", "must be an integer from 1 to 10000"],
    ["PORTAL_RATE_LIMIT_PER_IP", "10001", "must be an integer from 1 to 10000"],
    ["PORTAL_RATE_LIMIT_PER_IP", "1.5", "must be an integer from 1 to 10000"],
    ["PORTAL_RATE_LIMIT_PER_IP", "", "must be an integer from 1 to 10000"],
    [
      "PORTAL_KEY_REJECT_LIMIT_PER_IP",
      "0",
      "must be an integer from 1 to 1000",
    ],
    [
      "PORTAL_KEY_REJECT_LIMIT_PER_IP",
      "1001",
      "must be an integer from 1 to 1000",
    ],
    [
      "PORTAL_KEY_REJECT_LIMIT_PER_IP",
      "-1",
      "must be an integer from 1 to 1000",
    ],
  ])("P14: rejects %s=%j with a fixed message", (name, value, message) => {
    expect(errorText({ ...base, [name]: value })).toContain(
      `  - ${name} ${message}`,
    );
  });

  it("P14: reports portal problems in the same ConfigError as DCM, vault and HTTP problems, without echoing values", () => {
    const text = errorText({
      ...base,
      DCM_BASE_URL: CANARY,
      VAULT_MASTER_KEYS: CANARY,
      HTTP_PORT: CANARY,
      PORTAL_RATE_LIMIT_PER_IP: CANARY,
      PORTAL_KEY_REJECT_LIMIT_PER_IP: CANARY,
    });
    for (const name of [
      "DCM_BASE_URL",
      "VAULT_MASTER_KEYS",
      "HTTP_PORT",
      "PORTAL_RATE_LIMIT_PER_IP",
      "PORTAL_KEY_REJECT_LIMIT_PER_IP",
    ]) {
      expect(text).toContain(name);
    }
    expect(text).not.toContain(CANARY);
  });
});
