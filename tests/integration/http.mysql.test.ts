import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Pool } from "mysql2/promise";
import {
  afterAll,
  afterEach,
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
import { freshDatabase, testDbConfig } from "./db.js";

// SPEC-http-transport.md H1, H4, H5, H15 and H17 against MySQL 8.4, with
// src/http/main.ts as a real process (tasks/todo.md, Task 11).

const RING = `1:${randomBytes(32).toString("base64")}`;
const KEY_A = `dcm-key-A-${randomBytes(6).toString("hex")}`;
const KEY_B = `dcm-key-B-${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dirname, "../..");

let admin: Pool;
let dcm: { server: Server; url: string; keys: string[] };
beforeAll(async () => {
  admin = createVaultPool(testDbConfig());
  const keys: string[] = [];
  const server = createServer((req, res) => {
    keys.push(String(req.headers["api-key"]));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: 1, username: "examiner" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  dcm = {
    server,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    keys,
  };
});
afterAll(async () => {
  await admin.end();
  await new Promise<void>((resolve) => dcm.server.close(() => resolve()));
});
beforeEach(async () => {
  await admin.query("TRUNCATE TABLE vault_entries");
  await admin.query("TRUNCATE TABLE vault_audit_events");
  dcm.keys.length = 0;
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

interface Proc {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
}

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0))
    if (c.exitCode === null) c.kill("SIGKILL");
});

function startMain(env: Record<string, string>): Proc {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "src/http/main.ts"],
    {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", ...env },
    },
  );
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stdout!.on("data", (d: Buffer) => (stdout += d));
  child.stderr!.on("data", (d: Buffer) => (stderr += d));
  const exited = new Promise<number | null>((resolve) =>
    child.on("close", (code) => resolve(code)),
  );
  return { child, stdout: () => stdout, stderr: () => stderr, exited };
}

async function startServer() {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const proc = startMain({
    PUBLIC_BASE_URL: url,
    HTTP_PORT: String(port),
    DCM_BASE_URL: dcm.url,
    VAULT_DB_URL: inject("vaultTestDbUrl"),
    VAULT_DB_TLS_CA: inject("vaultTestCaPath"),
    VAULT_MASTER_KEYS: RING,
  });
  await expect
    .poll(() => proc.stdout() + proc.stderr(), { timeout: 20_000 })
    .toMatch(/"event":"listening"|failed/);
  expect(proc.stderr()).toBe("");
  return { url, proc };
}

async function seedVault(): Promise<KeyVault> {
  return createKeyVault({
    store: await createMysqlVaultStore(testDbConfig()),
    masterKeys: parseMasterKeyRing(RING),
    inactivityDays: 180,
  });
}

function compose(...args: string[]) {
  const r = spawnSync(
    "docker",
    ["compose", "-f", join(root, "compose.test.yaml"), ...args],
    { encoding: "utf8" },
  );
  if (r.status !== 0)
    throw new Error(`docker compose ${args.join(" ")} failed`);
}

describe("main.ts against MySQL", () => {
  it("serves a seeded user, follows key replacement and revoke, reports readiness, and exits 0 on SIGTERM", async () => {
    const { url, proc } = await startServer();
    const vault = await seedVault();
    try {
      const created = await vault.upsertKey(7, KEY_A);
      if (created.status !== "created") throw new Error("unreachable");
      const { token } = created;

      // H1: a real MCP client through the real URL.
      const client = new Client({ name: "it", version: "0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${url}/mcp/${token}`)),
      );
      expect((await client.listTools()).tools).toHaveLength(25);
      await client.callTool({ name: "xbit_whoami", arguments: {} });
      expect(dcm.keys).toEqual([KEY_A]);

      // H4: the same URL uses the replaced key.
      await vault.upsertKey(7, KEY_B);
      await client.callTool({ name: "xbit_whoami", arguments: {} });
      expect(dcm.keys).toEqual([KEY_A, KEY_B]);
      await client.close();

      // H5: revoked → 404.
      await vault.revoke(7);
      const after = await fetch(`${url}/mcp/${token}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(after.status).toBe(404);

      // H15: readiness follows MySQL.
      expect((await fetch(`${url}/readyz`)).status).toBe(200);
      compose("pause", "mysql");
      try {
        const res = await fetch(`${url}/readyz`);
        expect(res.status).toBe(503);
        expect(await res.text()).toBe('{"status":"unavailable"}');
      } finally {
        compose("unpause", "mysql");
      }
      await expect
        .poll(async () => (await fetch(`${url}/readyz`)).status, {
          timeout: 10_000,
        })
        .toBe(200);

      // H17: SIGTERM → drain, close the pool, exit 0.
      proc.child.kill("SIGTERM");
      expect(await proc.exited).toBe(0);
      expect(proc.stdout()).toContain('"event":"stopped"');

      const output = proc.stdout() + proc.stderr();
      for (const secret of [token, KEY_A, KEY_B, RING.slice(2)])
        expect(output).not.toContain(secret);
    } finally {
      await vault.close();
    }
  }, 60_000);

  it("exits 1 with the db:migrate message when a migration is pending", async () => {
    const fresh = await freshDatabase();
    try {
      const { user, password, host, port, database } = fresh.config;
      const proc = startMain({
        PUBLIC_BASE_URL: "http://127.0.0.1:3999",
        HTTP_PORT: String(await freePort()),
        DCM_BASE_URL: dcm.url,
        VAULT_DB_URL: `mysql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`,
        VAULT_DB_TLS_CA: inject("vaultTestCaPath"),
        VAULT_MASTER_KEYS: RING,
      });
      expect(await proc.exited).toBe(1);
      expect(proc.stderr()).toContain("db:migrate");
      expect(proc.stderr()).not.toContain(password);
      expect(proc.stdout()).not.toContain('"event":"listening"');
    } finally {
      await fresh.drop();
    }
  });

  it("exits 1 naming every bad variable when config is invalid", async () => {
    const proc = startMain({ DCM_API_KEY: "shared-CANARY", HTTP_PORT: "nope" });
    expect(await proc.exited).toBe(1);
    for (const name of [
      "PUBLIC_BASE_URL",
      "HTTP_PORT",
      "DCM_API_KEY",
      "DCM_BASE_URL",
      "VAULT_DB_URL",
      "VAULT_MASTER_KEYS",
    ]) {
      expect(proc.stderr()).toContain(name);
    }
    expect(proc.stderr()).not.toContain("CANARY");
  });
});
