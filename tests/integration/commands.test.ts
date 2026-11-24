import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
} from "vitest";
import { parseMasterKeyRing } from "../../src/vault/crypto.js";
import {
  createKeyVault,
  createMysqlVaultStore,
  type KeyVault,
} from "../../src/vault/index.js";
import { createVaultPool } from "../../src/vault/mysql-connect.js";
import { testDbConfig } from "./db.js";

// vault:purge-inactive and vault:rekey, run as real processes against MySQL
// (tasks/todo.md, Task 10). Seeding uses the vault API with an injected clock;
// the commands themselves use the real clock.

const DAY = 86_400_000;
const OLD_KEY = randomBytes(32).toString("base64");
const NEW_KEY = randomBytes(32).toString("base64");

let admin: Pool;
beforeAll(() => {
  admin = createVaultPool(testDbConfig());
});
afterAll(async () => {
  await admin.end();
});
beforeEach(async () => {
  await admin.query("TRUNCATE TABLE vault_entries");
  await admin.query("TRUNCATE TABLE vault_audit_events");
});

function dbEnv(): Record<string, string> {
  return {
    VAULT_DB_URL: inject("vaultTestDbUrl"),
    VAULT_DB_TLS_CA: inject("vaultTestCaPath"),
  };
}

function run(script: string, env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", `src/vault/${script}.ts`],
        { env: { PATH: process.env.PATH ?? "", ...env } },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d));
      child.stderr.on("data", (d: Buffer) => (stderr += d));
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    },
  );
}

/** A vault on the shared DB whose clock is `offsetMs` from now. */
async function vaultAt(ring: string, offsetMs = 0): Promise<KeyVault> {
  const store = await createMysqlVaultStore(testDbConfig());
  return createKeyVault({
    store,
    masterKeys: parseMasterKeyRing(ring),
    inactivityDays: 180,
    now: () => new Date(Date.now() + offsetMs),
  });
}

async function count(sql: string): Promise<number> {
  const [rows] = await admin.query<RowDataPacket[]>(sql);
  return Number(rows[0]?.["n"]);
}

/** Every secret a command must never print. */
function expectNoSecrets(output: string, extra: string[] = []) {
  const url = new URL(inject("vaultTestDbUrl"));
  for (const secret of [
    OLD_KEY,
    NEW_KEY,
    decodeURIComponent(url.password),
    url.port,
    ...extra,
  ]) {
    expect(output).not.toContain(secret);
  }
}

describe("vault:purge-inactive", () => {
  it("purges only inactive entries, prints the count, and is re-runnable", async () => {
    const stale = await vaultAt(`1:${OLD_KEY}`, -200 * DAY);
    const tokens: string[] = [];
    for (const id of [1, 2, 3]) {
      const r = await stale.upsertKey(id, `stale-key-${id}`);
      if (r.status === "created") tokens.push(r.token);
    }
    await stale.close();
    const fresh = await vaultAt(`1:${OLD_KEY}`);
    for (const id of [4, 5]) await fresh.upsertKey(id, `live-key-${id}`);

    // No VAULT_MASTER_KEYS: purge must not need it.
    const first = await run("purge-inactive", dbEnv());
    expect(first).toMatchObject({ code: 0, stderr: "" });
    expect(first.stdout.trim()).toBe("purged 3 inactive entries");
    expect(await count("SELECT COUNT(*) AS n FROM vault_entries")).toBe(2);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM vault_audit_events WHERE event = 'expired'",
      ),
    ).toBe(3);

    const second = await run("purge-inactive", dbEnv());
    expect(second.stdout.trim()).toBe("purged 0 inactive entries");
    expectNoSecrets(first.stdout + first.stderr + second.stdout, [
      ...tokens,
      "stale-key",
      "live-key",
    ]);
    await fresh.close();
  });

  it("honors VAULT_INACTIVITY_DAYS", async () => {
    const v = await vaultAt(`1:${OLD_KEY}`, -10 * DAY);
    await v.upsertKey(1, "k");
    await v.close();
    expect(
      (await run("purge-inactive", { ...dbEnv(), VAULT_INACTIVITY_DAYS: "30" }))
        .stdout,
    ).toContain("purged 0");
    expect(
      (await run("purge-inactive", { ...dbEnv(), VAULT_INACTIVITY_DAYS: "7" }))
        .stdout,
    ).toContain("purged 1");
  });

  it("exits 1 with the config message when env is missing", async () => {
    const result = await run("purge-inactive", {});
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("VAULT_DB_URL is required");
    expect(result.stderr).not.toContain("VAULT_MASTER_KEYS");
  });
});

describe("vault:rekey", () => {
  it("moves every entry to the new key, after which the old key can be dropped", async () => {
    const old = await vaultAt(`1:${OLD_KEY}`);
    const tokens = new Map<number, string>();
    for (const id of [1, 2, 3]) {
      const r = await old.upsertKey(id, `secret-key-${id}`);
      if (r.status === "created") tokens.set(id, r.token);
    }
    await old.close();

    const env = { ...dbEnv(), VAULT_MASTER_KEYS: `2:${NEW_KEY},1:${OLD_KEY}` };
    const first = await run("rekey", env);
    expect(first).toMatchObject({ code: 0, stderr: "" });
    expect(first.stdout.trim()).toBe(
      "re-encrypted 3 entries with key 2; 0 changed concurrently; 0 could not be decrypted",
    );
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM vault_entries WHERE master_key_id <> 2",
      ),
    ).toBe(0);

    const newOnly = await vaultAt(`2:${NEW_KEY}`);
    for (const [id, token] of tokens) {
      expect(await newOnly.resolve(token)).toEqual({
        dcmUserId: id,
        apiKey: `secret-key-${id}`,
      });
    }
    await newOnly.close();

    const second = await run("rekey", env);
    expect(second.stdout.trim()).toMatch(/^re-encrypted 0 entries/);
    expectNoSecrets(first.stdout + first.stderr + second.stdout, [
      ...tokens.values(),
      "secret-key",
    ]);
  });

  it("exits 1 and warns not to drop the old key when an entry can't be decrypted", async () => {
    const old = await vaultAt(`1:${OLD_KEY}`);
    await old.upsertKey(1, "k1");
    await old.upsertKey(2, "k2");
    await old.close();
    await admin.query(
      "UPDATE vault_entries SET key_tag = UNHEX(REPEAT('00', 16)) WHERE dcm_user_id = 2",
    );

    const result = await run("rekey", {
      ...dbEnv(),
      VAULT_MASTER_KEYS: `2:${NEW_KEY},1:${OLD_KEY}`,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("re-encrypted 1 entries");
    expect(result.stdout).toContain("1 could not be decrypted");
    expect(result.stderr).toContain("Do not remove any old key");
    expectNoSecrets(result.stdout + result.stderr);
  });

  it("requires VAULT_MASTER_KEYS", async () => {
    const result = await run("rekey", dbEnv());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("VAULT_MASTER_KEYS is required");
  });
});
