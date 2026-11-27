import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { ConfigError } from "../../src/config.js";
import {
  loadVaultConfig,
  loadVaultDbConfig,
  loadVaultPurgeConfig,
} from "../../src/vault/config.js";

const PASSWORD = "p@ss:CANARY/pw";
const MASTER = randomBytes(32).toString("base64");
const DB_URL = `mysql://vault:${encodeURIComponent(PASSWORD)}@db.internal:3307/xbit_vault`;

const dir = mkdtempSync(join(tmpdir(), "vault-config-test-"));
const caPath = join(dir, "ca.pem");
writeFileSync(
  caPath,
  "-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n",
);
const notPemPath = join(dir, "not-a-cert.txt");
writeFileSync(notPemPath, "hello\n");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const base = { VAULT_DB_URL: DB_URL, VAULT_MASTER_KEYS: `1:${MASTER}` };

function errorText(env: Record<string, string | undefined>): string {
  try {
    loadVaultConfig(env);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as Error).message;
  }
  throw new Error("expected loadVaultConfig to throw");
}

describe("loadVaultConfig", () => {
  it("parses a minimal env with defaults", () => {
    const config = loadVaultConfig(base);
    expect(config.db).toEqual({
      host: "db.internal",
      port: 3307,
      user: "vault",
      password: PASSWORD,
      database: "xbit_vault",
      tls: { mode: "required" },
      poolSize: 10,
      maxIdleSeconds: 240,
      maxLifetimeSeconds: 1500,
    });
    expect(config.masterKeys.activeId).toBe(1);
    expect(config.inactivityDays).toBe(180);
  });

  it("defaults the port to 3306 and allows an empty password", () => {
    const config = loadVaultConfig({
      ...base,
      VAULT_DB_URL: "mysql://vault@localhost/xbit_vault",
    });
    expect(config.db.port).toBe(3306);
    expect(config.db.password).toBe("");
  });

  it("reads overrides", () => {
    const k2 = randomBytes(32).toString("base64");
    const config = loadVaultConfig({
      ...base,
      VAULT_DB_TLS: "required",
      VAULT_DB_TLS_CA: caPath,
      VAULT_DB_POOL_SIZE: "25",
      VAULT_MASTER_KEYS: `2:${k2},1:${MASTER}`,
      VAULT_INACTIVITY_DAYS: "30",
    });
    expect(config.db.tls).toEqual({
      mode: "required",
      ca: expect.any(Buffer),
    });
    if (config.db.tls.mode !== "required") throw new Error("unreachable");
    expect(config.db.tls.ca?.toString()).toContain("BEGIN CERTIFICATE");
    expect(config.db.poolSize).toBe(25);
    expect(config.masterKeys.ids).toEqual([2, 1]);
    expect(config.inactivityDays).toBe(30);
  });

  it("allows TLS off (local Docker tests)", () => {
    expect(loadVaultConfig({ ...base, VAULT_DB_TLS: "off" }).db.tls).toEqual({
      mode: "off",
    });
  });

  it("names every missing required variable at once", () => {
    const text = errorText({});
    expect(text).toMatch(/^Invalid vault configuration:/);
    expect(text).toContain("VAULT_DB_URL is required");
    expect(text).toContain("VAULT_MASTER_KEYS is required");
  });

  it.each([
    ["not a URL", "nope"],
    ["wrong scheme", "postgres://vault@db/xbit"],
    ["no database", "mysql://vault:pw@db.internal:3306"],
    ["no database (slash only)", "mysql://vault:pw@db.internal:3306/"],
    ["nested path", "mysql://vault:pw@db.internal/a/b"],
    ["no user", "mysql://db.internal/xbit"],
    ["query parameters", "mysql://vault:pw@db.internal/xbit?ssl=false"],
    ["fragment", "mysql://vault:pw@db.internal/xbit#x"],
    ["bad percent-encoding", "mysql://vault:%zz@db.internal/xbit"],
  ])("rejects VAULT_DB_URL with %s", (_label, url) => {
    expect(errorText({ ...base, VAULT_DB_URL: url })).toMatch(
      /- VAULT_DB_URL /,
    );
  });

  it.each([
    ["VAULT_DB_TLS", "maybe"],
    ["VAULT_DB_TLS", "REQUIRED"],
    ["VAULT_DB_TLS_CA", join(dir, "missing.pem")],
    ["VAULT_DB_TLS_CA", notPemPath],
    ["VAULT_DB_TLS_CA", dir],
    ["VAULT_DB_POOL_SIZE", "0"],
    ["VAULT_DB_POOL_SIZE", "1001"],
    ["VAULT_DB_POOL_SIZE", "ten"],
    ["VAULT_INACTIVITY_DAYS", "0"],
    ["VAULT_INACTIVITY_DAYS", "3651"],
    ["VAULT_INACTIVITY_DAYS", "1.5"],
    ["VAULT_INACTIVITY_DAYS", ""],
    ["VAULT_DB_MAX_IDLE_SECONDS", "0"],
    ["VAULT_DB_MAX_IDLE_SECONDS", "86401"],
    ["VAULT_DB_MAX_IDLE_SECONDS", "4m"],
    ["VAULT_DB_MAX_LIFETIME_SECONDS", "59"],
    ["VAULT_DB_MAX_LIFETIME_SECONDS", "86401"],
    ["VAULT_DB_MAX_LIFETIME_SECONDS", ""],
  ])("rejects %s=%j", (name, value) => {
    expect(errorText({ ...base, [name]: value })).toContain(`- ${name} `);
  });

  it("A15: reads the pool limits at their range edges", () => {
    const low = loadVaultConfig({
      ...base,
      VAULT_DB_MAX_IDLE_SECONDS: "1",
      VAULT_DB_MAX_LIFETIME_SECONDS: "60",
    });
    expect(low.db.maxIdleSeconds).toBe(1);
    expect(low.db.maxLifetimeSeconds).toBe(60);
    const high = loadVaultConfig({
      ...base,
      VAULT_DB_MAX_IDLE_SECONDS: "86400",
      VAULT_DB_MAX_LIFETIME_SECONDS: "86400",
    });
    expect(high.db.maxIdleSeconds).toBe(86400);
    expect(high.db.maxLifetimeSeconds).toBe(86400);
  });

  it("A15: never echoes a bad pool limit", () => {
    const text = errorText({
      ...base,
      VAULT_DB_MAX_IDLE_SECONDS: "CANARY",
      VAULT_DB_MAX_LIFETIME_SECONDS: "CANARY",
    });
    expect(text).toContain("- VAULT_DB_MAX_IDLE_SECONDS ");
    expect(text).toContain("- VAULT_DB_MAX_LIFETIME_SECONDS ");
    expect(text).not.toContain("CANARY");
  });

  it("rejects a CA when TLS is off", () => {
    expect(
      errorText({ ...base, VAULT_DB_TLS: "off", VAULT_DB_TLS_CA: caPath }),
    ).toContain("- VAULT_DB_TLS_CA ");
  });

  it("reports master key ring problems under VAULT_MASTER_KEYS", () => {
    expect(
      errorText({ ...base, VAULT_MASTER_KEYS: `1:${MASTER},1:${MASTER}` }),
    ).toMatch(/- VAULT_MASTER_KEYS entry 2 repeats an id/);
  });

  it("never echoes env values in errors", () => {
    const text = errorText({
      VAULT_DB_URL: `mysql://vault:${encodeURIComponent(PASSWORD)}@db.internal/xbit?ssl=0`,
      VAULT_MASTER_KEYS: `1:${MASTER.slice(0, -2)}`,
      VAULT_DB_TLS: "CANARY-tls",
      VAULT_DB_TLS_CA: join(dir, "CANARY-missing.pem"),
      VAULT_DB_POOL_SIZE: "CANARY",
      VAULT_INACTIVITY_DAYS: "CANARY",
    });
    // Six problems, one line each.
    expect(text.split("\n").filter((l) => l.startsWith("  - "))).toHaveLength(
      6,
    );
    for (const secret of ["CANARY", "db.internal", MASTER.slice(0, 20)]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain(encodeURIComponent(PASSWORD));
  });

  it("keeps the DB password and master keys out of logs and JSON", () => {
    const config = loadVaultConfig(base);
    for (const text of [
      JSON.stringify(config),
      inspect(config, { depth: 10 }),
      String(config.db),
    ]) {
      expect(text).not.toContain(MASTER);
      expect(text).not.toContain("CANARY");
    }
    expect(JSON.stringify(config.db)).toContain('"password":"[redacted]"');
    // The real value is still there for the driver.
    expect(config.db.password).toBe(PASSWORD);
    expect({ ...config.db }.password).toBe(PASSWORD);
  });
});

describe("loadVaultDbConfig (used by db:migrate)", () => {
  it("needs only the DB variables, not the master keys", () => {
    const db = loadVaultDbConfig({ VAULT_DB_URL: DB_URL, VAULT_DB_TLS: "off" });
    expect(db).toMatchObject({
      host: "db.internal",
      port: 3307,
      user: "vault",
      database: "xbit_vault",
      tls: { mode: "off" },
      poolSize: 10,
    });
    expect(db.password).toBe(PASSWORD);
    expect(JSON.stringify(db)).not.toContain("CANARY");
  });

  it("ignores master key and inactivity variables entirely", () => {
    expect(() =>
      loadVaultDbConfig({
        VAULT_DB_URL: DB_URL,
        VAULT_MASTER_KEYS: "garbage",
        VAULT_INACTIVITY_DAYS: "-5",
      }),
    ).not.toThrow();
  });

  it("A15: ignores the pool limits, which only the long-lived pool uses", () => {
    const db = loadVaultDbConfig({
      VAULT_DB_URL: DB_URL,
      VAULT_DB_MAX_IDLE_SECONDS: "garbage",
      VAULT_DB_MAX_LIFETIME_SECONDS: "garbage",
    });
    expect(db.maxIdleSeconds).toBeUndefined();
    expect(db.maxLifetimeSeconds).toBeUndefined();
  });

  it("reports only DB problems", () => {
    let text = "";
    try {
      loadVaultDbConfig({ VAULT_DB_TLS: "maybe" });
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      text = (err as Error).message;
    }
    expect(text).toContain("- VAULT_DB_URL is required");
    expect(text).toContain("- VAULT_DB_TLS ");
    expect(text).not.toContain("VAULT_MASTER_KEYS");
  });
});

describe("loadVaultPurgeConfig (used by vault:purge-inactive)", () => {
  it("reads the DB settings and inactivity days, never the master keys", () => {
    const config = loadVaultPurgeConfig({
      VAULT_DB_URL: DB_URL,
      VAULT_INACTIVITY_DAYS: "30",
      VAULT_MASTER_KEYS: "garbage",
    });
    expect(config.db.database).toBe("xbit_vault");
    expect(config.inactivityDays).toBe(30);
    expect(Object.keys(config).sort()).toEqual(["db", "inactivityDays"]);
  });

  it("A15: reads the pool limits too, with the app's defaults", () => {
    expect(loadVaultPurgeConfig({ VAULT_DB_URL: DB_URL }).db).toMatchObject({
      maxIdleSeconds: 240,
      maxLifetimeSeconds: 1500,
    });
    expect(
      loadVaultPurgeConfig({
        VAULT_DB_URL: DB_URL,
        VAULT_DB_MAX_IDLE_SECONDS: "30",
      }).db.maxIdleSeconds,
    ).toBe(30);
  });

  it("defaults inactivity to 180 days, matching the app", () => {
    expect(loadVaultPurgeConfig({ VAULT_DB_URL: DB_URL }).inactivityDays).toBe(
      180,
    );
  });

  it("rejects bad inactivity days", () => {
    expect(() =>
      loadVaultPurgeConfig({
        VAULT_DB_URL: DB_URL,
        VAULT_INACTIVITY_DAYS: "0",
      }),
    ).toThrow(/VAULT_INACTIVITY_DAYS/);
  });
});
