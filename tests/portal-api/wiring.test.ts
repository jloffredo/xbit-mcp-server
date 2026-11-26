import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { loadHttpConfig } from "../../src/http/config.js";
import { createHttpModeApp } from "../../src/http/http-mode.js";
import { createDcmStub, createMemoryVault } from "../http/helpers.js";
import { ME_USER, meResponse } from "./helpers.js";

const KEY = "dcm-key-W-3c4d5e";
let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) =>
    server ? server.close(() => resolve()) : resolve(),
  );
  server = undefined;
});

/** createHttpModeApp from loadHttpConfig, as main.ts builds it. */
async function start(env: Record<string, string> = {}) {
  server = createServer();
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server!.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = loadHttpConfig({
    PUBLIC_BASE_URL: url,
    DCM_BASE_URL: "https://dcm.example.org",
    VAULT_DB_URL: "mysql://vault:pw@db.internal:3306/xbit_vault",
    VAULT_MASTER_KEYS: `1:${randomBytes(32).toString("base64")}`,
    ...env,
  });
  const dcm = createDcmStub(() => meResponse());
  const logs: string[] = [];
  server.on(
    "request",
    createHttpModeApp({
      config,
      vault: createMemoryVault(),
      dcmFetch: dcm.fetch,
      log: (line) => logs.push(line),
    }),
  );
  const post = (path: string) =>
    fetch(`${url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: KEY }),
    });
  return { url, post, dcm };
}

describe("P14: wiring", () => {
  it("P14: the HTTP-mode app mounts portal-api at /api, so registration no longer gets the transport's 404", async () => {
    const { url, post, dcm } = await start();
    const res = await post("/api/v1/registration");
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "created", dcmUserId: ME_USER.id });
    expect(String(body.mcpUrl).startsWith(`${url}/mcp/`)).toBe(true);
    expect(dcm.requests).toEqual([
      { method: "GET", path: "/api/v1/me", apiKey: KEY },
    ]);

    const unknown = await post("/api/v1/nope");
    expect(await unknown.json()).toStrictEqual({
      error: { code: "not_found", message: "Not found." },
    });
  });

  it("P14: the router uses PORTAL_RATE_LIMIT_PER_IP from config", async () => {
    const { post } = await start({ PORTAL_RATE_LIMIT_PER_IP: "2" });
    expect((await post("/api/v1/registration/status")).status).toBe(200);
    expect((await post("/api/v1/registration/status")).status).toBe(200);
    expect((await post("/api/v1/registration/status")).status).toBe(429);
  });
});
