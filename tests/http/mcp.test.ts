import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "../../src/server.js";
import { connect as connectStdioServer } from "../helpers.js";
import {
  connectClient,
  jsonResponse,
  PUBLIC_BASE_URL,
  register,
  startApp,
  type StartAppOptions,
} from "./helpers.js";

const KEY_A = "key-for-user-a";
const KEY_B = "key-for-user-b";

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "raw", version: "0" },
  },
};

/** A raw MCP POST, for checking status codes the SDK client hides. */
function rawPost(url: string, token: string, body: unknown = INITIALIZE) {
  return fetch(`${url}/mcp/${token}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });
}

let app: Awaited<ReturnType<typeof startApp>> | undefined;
const clients: Array<{ close(): Promise<void> }> = [];

async function start(options?: StartAppOptions) {
  app = await startApp(options);
  return app;
}

async function client(url: string, token: string) {
  const c = await connectClient(url, token);
  clients.push(c);
  return c;
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await app?.close();
  app = undefined;
});

describe("POST /mcp/:token", () => {
  it("H1: initialize, tools/list and tools/call work with the user's key", async () => {
    const { url, vault, dcmRequests } = await start();
    const token = await register(vault, 7, KEY_A);
    const { client: mcp, call } = await client(url, token);

    const stdio = await connectStdioServer();
    const expected = (await stdio.client.listTools()).tools.map((t) => t.name);
    await stdio.client.close();

    const { tools } = await mcp.listTools();
    expect(tools).toHaveLength(25);
    expect(tools.map((t) => t.name)).toEqual(expected);

    const result = await call("xbit_whoami");
    expect(result.isError).toBe(false);
    expect(dcmRequests).toEqual([
      { method: "GET", path: "/api/v1/me", apiKey: KEY_A },
    ]);
  });

  it("H2: concurrent requests for two users each reach DCM with their own key only", async () => {
    const { url, vault, dcmRequests } = await start({
      dcmResponder: (r) => jsonResponse({ keySeen: r.apiKey }),
    });
    const tokenA = await register(vault, 1, KEY_A);
    const tokenB = await register(vault, 2, KEY_B);
    const a = await client(url, tokenA);
    const b = await client(url, tokenB);

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        (i % 2 === 0 ? a : b).call("xbit_whoami").then((r) => ({ i, r })),
      ),
    );

    for (const { i, r } of results) {
      expect(JSON.parse(r.text)).toEqual({
        keySeen: i % 2 === 0 ? KEY_A : KEY_B,
      });
    }
    expect(dcmRequests).toHaveLength(50);
    expect(new Set(dcmRequests.map((r) => r.apiKey))).toEqual(
      new Set([KEY_A, KEY_B]),
    );
  });

  it("H4: a replaced key is used on the next request, same URL", async () => {
    const { url, vault, dcmRequests } = await start();
    const token = await register(vault, 7, KEY_A);
    const { call } = await client(url, token);

    await call("xbit_whoami");
    expect(await vault.upsertKey(7, KEY_B)).toEqual({ status: "updated" });
    await call("xbit_whoami");

    expect(dcmRequests.map((r) => r.apiKey)).toEqual([KEY_A, KEY_B]);
  });

  it("H5: after revoke the token gets 404", async () => {
    const { url, vault } = await start();
    const token = await register(vault, 7, KEY_A);
    expect((await rawPost(url, token)).status).toBe(200);

    await vault.revoke(7);
    expect((await rawPost(url, token)).status).toBe(404);
  });

  it("H5: after reissue the old token gets 404 and the new one works", async () => {
    const { url, vault, dcmRequests } = await start();
    const oldToken = await register(vault, 7, KEY_A);
    const newToken = await vault.reissueToken(7);
    if (!newToken) throw new Error("expected a new token");

    expect((await rawPost(url, oldToken)).status).toBe(404);
    const { call } = await client(url, newToken);
    await call("xbit_whoami");
    expect(dcmRequests.at(-1)?.apiKey).toBe(KEY_A);
  });

  it("H10: a DCM 401 for the stored key points the user at the portal", async () => {
    const { url, vault } = await start({
      dcmResponder: () => new Response("", { status: 401 }),
    });
    const token = await register(vault, 7, KEY_A);
    const { call } = await client(url, token);

    expect(await call("xbit_whoami")).toEqual({
      isError: true,
      text: `DCM rejected your stored API key (401). Register your current key at ${PUBLIC_BASE_URL}.`,
    });
  });

  it("H10: stdio keeps the v1 401 message", async () => {
    const stdio = await connectStdioServer(
      () => new Response("", { status: 401 }),
    );
    expect(await stdio.call("xbit_whoami")).toEqual({
      isError: true,
      text: "DCM rejected the API key (401). Check DCM_API_KEY.",
    });
    await stdio.client.close();
  });

  it("builds and closes one McpServer per request", async () => {
    let created = 0;
    let closed = 0;
    const counting: typeof createServer = (dcm) => {
      created++;
      const server = createServer(dcm);
      const close = server.close.bind(server);
      server.close = async () => {
        closed++;
        await close();
      };
      return server;
    };
    const { url, vault } = await start({ createServer: counting });
    const token = await register(vault, 7, KEY_A);

    for (let i = 0; i < 20; i++) {
      const res = await rawPost(url, token);
      expect(res.status).toBe(200);
      await res.text();
    }
    await expect.poll(() => closed).toBe(20);
    expect(created).toBe(20);
  });

  it("issues only GET requests to DCM", async () => {
    const { url, vault, dcmRequests } = await start();
    const token = await register(vault, 7, KEY_A);
    const { client: mcp, call } = await client(url, token);

    const { tools } = await mcp.listTools();
    // Calls every tool that takes no required arguments.
    for (const tool of tools) {
      if ((tool.inputSchema.required ?? []).length === 0) await call(tool.name);
    }
    expect(dcmRequests.length).toBeGreaterThan(0);
    expect(new Set(dcmRequests.map((r) => r.method))).toEqual(new Set(["GET"]));
  });
});
