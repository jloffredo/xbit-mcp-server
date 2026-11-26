import { spawn, type ChildProcess } from "node:child_process";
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
import { createVaultPool } from "../../src/vault/mysql-connect.js";
import { testDbConfig } from "./db.js";

// SPEC-portal-api P1–P5, P14 and P15 against MySQL 8.4, with
// src/http/main.ts as a real process (tasks/todo.md, Task 7).

const RING = `1:${randomBytes(32).toString("base64")}`;
const KEY_A = `dcm-key-A-${randomBytes(6).toString("hex")}`;
const KEY_B = `dcm-key-B-${randomBytes(6).toString("hex")}`;
const DCM_USER_ID = 238;
const root = join(import.meta.dirname, "../..");

let admin: Pool;
let dcm: { server: Server; url: string; keys: string[] };
beforeAll(async () => {
  admin = createVaultPool(testDbConfig());
  const keys: string[] = [];
  // Any key is a valid user, in the sandbox's /me envelope (Task 1).
  const server = createServer((req, res) => {
    keys.push(String(req.headers["api-key"]));
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        success: true,
        message: "OK",
        data: { id: DCM_USER_ID, username: "examiner", active: true },
      }),
    );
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

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0))
    if (c.exitCode === null) c.kill("SIGKILL");
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

async function startServer() {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "src/http/main.ts"],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH ?? "",
        PUBLIC_BASE_URL: url,
        HTTP_PORT: String(port),
        DCM_BASE_URL: dcm.url,
        VAULT_DB_URL: inject("vaultTestDbUrl"),
        VAULT_DB_TLS_CA: inject("vaultTestCaPath"),
        VAULT_MASTER_KEYS: RING,
        // P15 sends 10 requests at once, plus the flow; keep P9 out of the way.
        PORTAL_RATE_LIMIT_PER_IP: "1000",
      },
    },
  );
  children.push(child);
  let output = "";
  child.stdout!.on("data", (d: Buffer) => (output += d));
  child.stderr!.on("data", (d: Buffer) => (output += d));
  await expect
    .poll(() => output, { timeout: 20_000 })
    .toMatch(/"event":"listening"|failed/);
  expect(output).toMatch(/"event":"listening"/);
  return { url, output: () => output };
}

async function api(url: string, path: string, apiKey: string) {
  const res = await fetch(`${url}/api/v1/registration${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ apiKey }),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

async function mcpStatus(url: string, token: string): Promise<number> {
  const res = await fetch(`${url}/mcp/${token}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  await res.body?.cancel();
  return res.status;
}

const tokenOf = (url: string, mcpUrl: unknown) =>
  String(mcpUrl).slice(`${url}/mcp/`.length);

describe("portal-api through main.ts against MySQL", () => {
  it("P1–P5, P14: register, use the URL, replace, status, reissue, revoke", async () => {
    const { url, output } = await startServer();

    // P1: register, and use the URL with a real MCP client.
    const created = await api(url, "", KEY_A);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      status: "created",
      dcmUserId: DCM_USER_ID,
    });
    const token1 = tokenOf(url, created.body.mcpUrl);

    const client = new Client({ name: "it", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/mcp/${token1}`)),
    );
    expect((await client.listTools()).tools).toHaveLength(25);
    await client.callTool({ name: "xbit_whoami", arguments: {} });
    expect(dcm.keys.at(-1)).toBe(KEY_A);

    // P2: replace the key; the same URL now uses it.
    const updated = await api(url, "", KEY_B);
    expect(updated).toEqual({
      status: 200,
      body: { status: "updated", dcmUserId: DCM_USER_ID, username: "examiner" },
    });
    await client.callTool({ name: "xbit_whoami", arguments: {} });
    expect(dcm.keys.at(-1)).toBe(KEY_B);
    await client.close();

    // P5: status, with lastUsedAt set by the calls above.
    const status = await api(url, "/status", KEY_B);
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({
      registered: true,
      dcmUserId: DCM_USER_ID,
    });
    expect(status.body.lastUsedAt).toEqual(expect.any(String));

    // P3: reissue; the old URL dies, the new one works.
    const reissued = await api(url, "/reissue", KEY_B);
    expect(reissued.status).toBe(200);
    const token2 = tokenOf(url, reissued.body.mcpUrl);
    expect(token2).not.toBe(token1);
    expect(await mcpStatus(url, token1)).toBe(404);
    expect(await mcpStatus(url, token2)).toBe(200);

    // P4: revoke; both URLs are 404, and a second revoke is not_registered.
    expect(await api(url, "/revoke", KEY_B)).toEqual({
      status: 200,
      body: { status: "revoked", dcmUserId: DCM_USER_ID, username: "examiner" },
    });
    expect(await mcpStatus(url, token1)).toBe(404);
    expect(await mcpStatus(url, token2)).toBe(404);
    expect((await api(url, "/revoke", KEY_B)).status).toBe(404);
    expect((await api(url, "/status", KEY_B)).body).toMatchObject({
      registered: false,
    });

    // Nothing secret in the process output.
    await expect
      .poll(() => output())
      .toContain('"route":"/api/v1/registration/revoke"');
    for (const secret of [KEY_A, KEY_B, token1, token2, RING.slice(2)])
      expect(output()).not.toContain(secret);
  });

  it("P15: 10 parallel registrations for one new user give one created and nine updated, on MySQL", async () => {
    const { url } = await startServer();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => api(url, "", `${KEY_A}-${i}`)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(9);
    for (const r of results.filter((r) => r.status === 200))
      expect(r.body.status).toBe("updated");

    const [rows] = await admin.query(
      "SELECT COUNT(*) AS n FROM vault_entries WHERE dcm_user_id = ?",
      [DCM_USER_ID],
    );
    expect((rows as Array<{ n: number }>)[0]?.n).toBe(1);
  });
});
