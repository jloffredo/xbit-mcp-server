import { randomBytes } from "node:crypto";
import { createServer as createHttpServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import type { Router } from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHttpApp, type HttpAppDeps } from "../../src/http/app.js";
import { HTTP_DEFAULTS, type HttpConfig } from "../../src/http/config.js";
import { parseMasterKeyRing } from "../../src/vault/crypto.js";
import { createKeyVault, type KeyVault } from "../../src/vault/index.js";
import { MemoryVaultStore } from "../vault/memory-store.js";

export const DCM_BASE_URL = "https://dcm.example.org";

export interface DcmRequest {
  method: string;
  path: string;
  apiKey: string | null;
}

/**
 * Answers a DCM request; return undefined to fall back to `{}`. It may be
 * async, and gets the request's abort signal so it can model a hang.
 */
export type DcmResponder = (
  request: DcmRequest,
  signal?: AbortSignal,
) => Response | undefined | Promise<Response | undefined>;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A DCM fetch stand-in that records the method, path and api-key header. */
export function createDcmStub(responder: DcmResponder = () => undefined) {
  const requests: DcmRequest[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request: DcmRequest = {
      method: init?.method ?? "GET",
      path: new URL(String(input)).pathname,
      apiKey: new Headers(init?.headers).get("api-key"),
    };
    requests.push(request);
    return (
      (await responder(request, init?.signal ?? undefined)) ?? jsonResponse({})
    );
  };
  return { fetch, requests };
}

export function createMemoryVault(now?: () => Date): KeyVault {
  return createKeyVault({
    store: new MemoryVaultStore(),
    masterKeys: parseMasterKeyRing(`1:${randomBytes(32).toString("base64")}`),
    inactivityDays: 180,
    ...(now && { now }),
  });
}

/** Registers a key and returns its token. */
export async function register(
  vault: KeyVault,
  dcmUserId: number,
  apiKey: string,
): Promise<string> {
  const result = await vault.upsertKey(dcmUserId, apiKey);
  if (result.status !== "created") throw new Error("expected a new entry");
  return result.token;
}

/** What a test's portal router can be built from, once the port is bound. */
export interface ApiRouterContext {
  publicBaseUrl: string;
  vault: KeyVault;
  dcmFetch: typeof fetch;
  now: () => number;
}

export interface StartAppOptions extends Partial<Omit<HttpAppDeps, "config">> {
  dcmResponder?: DcmResponder;
  config?: Partial<HttpConfig>;
  /** Builds `apiRouter` with the bound URL and the same vault, DCM stub and clock; wins over `apiRouter`. */
  makeApiRouter?: (ctx: ApiRouterContext) => Router;
}

/**
 * createHttpApp on an ephemeral port, with an in-memory vault and stub DCM.
 * The port is bound first so `publicBaseUrl` can be the real origin: fetch
 * can't override `Host`, and the Host guard (H7) checks it against that URL.
 */
export async function startApp(options: StartAppOptions = {}) {
  const { dcmResponder, config, makeApiRouter, ...overrides } = options;
  const server = createHttpServer();
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  const vault = createMemoryVault();
  const dcm = createDcmStub(dcmResponder);
  const logs: string[] = [];
  const apiRouter = makeApiRouter?.({
    publicBaseUrl: url,
    vault,
    dcmFetch: dcm.fetch,
    now: overrides.now ?? Date.now,
  });
  const app = createHttpApp({
    vault,
    log: (line) => logs.push(line),
    dcm: { baseUrl: DCM_BASE_URL, timeoutMs: 1000, fetch: dcm.fetch },
    config: { ...HTTP_DEFAULTS, publicBaseUrl: url, ...config },
    ...overrides,
    ...(apiRouter && { apiRouter }),
  });
  server.on("request", app);

  return {
    url,
    vault,
    dcmRequests: dcm.requests,
    /** Log lines written by the app (unless a test passed its own `log`). */
    logs,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A real MCP client connected to <url>/mcp/<token>. */
export async function connectClient(url: string, token: string) {
  const client = new Client({ name: "http-test-client", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp/${token}`)),
  );

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return {
      isError: result.isError === true,
      text: content.map((c) => c.text).join("\n"),
    };
  }

  return { client, call, close: () => client.close() };
}

export interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/**
 * A request over node:http, which (unlike fetch) can send any Host header.
 * `url` is the app's origin; `path` may include a query string.
 */
export function rawRequest(
  url: string,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
  },
): Promise<RawResponse> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname,
        port,
        method: options.method ?? "POST",
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}
