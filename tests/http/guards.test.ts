import { afterEach, describe, expect, it, vi } from "vitest";
import { rawRequest, register, startApp, type RawResponse } from "./helpers.js";

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "raw", version: "0" },
  },
});

const ACCEPT = "application/json, text/event-stream";
const rpcError = (code: number, message: string) =>
  JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null });

let app: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

/** Starts the app with one registered user; returns what tests need. */
async function setup() {
  app = await startApp();
  const token = await register(app.vault, 1, "k");
  const resolve = vi.spyOn(app.vault, "resolve");
  const host = new URL(app.url).host;
  const mcp = (headers: Record<string, string> = {}, body = INITIALIZE) =>
    rawRequest(app!.url, {
      path: `/mcp/${token}`,
      headers: {
        host,
        "content-type": "application/json",
        accept: ACCEPT,
        ...headers,
      },
      body,
    });
  return { url: app.url, host, token, resolve, mcp };
}

describe("H7: Host and Origin", () => {
  it("a Host other than PUBLIC_BASE_URL's gets 403 before the vault", async () => {
    const { mcp, resolve } = await setup();
    for (const host of ["evil.example", "127.0.0.1", "mcp.example.org"]) {
      const res = await mcp({ host });
      expect(res.status).toBe(403);
      expect(res.body).toBe(rpcError(-32000, "Forbidden"));
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("the Host check ignores case", async () => {
    const { mcp, host } = await setup();
    expect((await mcp({ host: host.toUpperCase() })).status).toBe(200);
  });

  it("a foreign Origin gets 403 before the vault", async () => {
    const { mcp, resolve, url } = await setup();
    for (const origin of [
      "https://evil.example",
      "null",
      url.replace("http:", "https:"),
    ]) {
      expect((await mcp({ origin })).status).toBe(403);
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("no Origin, or the matching Origin, is allowed", async () => {
    const { mcp, url } = await setup();
    expect((await mcp()).status).toBe(200);
    expect((await mcp({ origin: url })).status).toBe(200);
  });

  it("no CORS headers on any /mcp response, including a preflight", async () => {
    const { url, host, token, mcp } = await setup();
    const responses = [
      await mcp(),
      await mcp({ origin: "https://evil.example" }),
      await rawRequest(url, {
        method: "OPTIONS",
        path: `/mcp/${token}`,
        headers: {
          host,
          origin: url,
          "access-control-request-method": "POST",
        },
      }),
    ];
    for (const res of responses) {
      const cors = Object.keys(res.headers).filter((h) =>
        h.startsWith("access-control-"),
      );
      expect(cors).toEqual([]);
    }
  });
});

describe("H8: bad requests", () => {
  it("a body over 256 KiB gets 413", async () => {
    const { mcp, resolve } = await setup();
    const big = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "x",
      params: { pad: "a".repeat(300 * 1024) },
    });
    const res = await mcp({}, big);
    expect(res.status).toBe(413);
    expect(res.body).toBe(rpcError(-32000, "Request body too large"));
    expect(resolve).not.toHaveBeenCalled();
  });

  it("a Content-Type other than application/json gets 415", async () => {
    const { mcp, resolve } = await setup();
    for (const type of ["text/plain", "application/x-www-form-urlencoded"]) {
      const res = await mcp({ "content-type": type });
      expect(res.status).toBe(415);
      expect(res.body).toBe(rpcError(-32000, "Unsupported media type"));
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("a missing Content-Type gets 415", async () => {
    const { url, host, token } = await setup();
    const res = await rawRequest(url, {
      path: `/mcp/${token}`,
      headers: { host, accept: ACCEPT },
      body: INITIALIZE,
    });
    expect(res.status).toBe(415);
  });

  it("application/json with a charset is accepted", async () => {
    const { mcp } = await setup();
    expect(
      (await mcp({ "content-type": "application/json; charset=utf-8" })).status,
    ).toBe(200);
  });

  it("invalid JSON gets 400 / -32700 and the body is never echoed", async () => {
    const { mcp, resolve } = await setup();
    const res = await mcp({}, '{"jsonrpc": "2.0", "CANARY-INPUT": ');
    expect(res.status).toBe(400);
    expect(res.body).toBe(rpcError(-32700, "Parse error"));
    expect(res.body).not.toContain("CANARY");
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("H12: response headers", () => {
  it("are on a 200, 403, 404, 405, 413 and 415", async () => {
    const { url, host, token, mcp } = await setup();
    const responses: Record<string, RawResponse> = {
      200: await mcp(),
      403: await mcp({ host: "evil.example" }),
      404: await rawRequest(url, {
        method: "GET",
        path: "/nope",
        headers: { host },
      }),
      405: await rawRequest(url, {
        method: "GET",
        path: `/mcp/${token}`,
        headers: { host },
      }),
      413: await mcp({}, `{"pad":"${"a".repeat(300 * 1024)}"}`),
      415: await mcp({ "content-type": "text/plain" }),
    };
    for (const [status, res] of Object.entries(responses)) {
      expect(res.status, status).toBe(Number(status));
      expect(res.headers["cache-control"], status).toBe("no-store");
      expect(res.headers["referrer-policy"], status).toBe("no-referrer");
      expect(res.headers["x-content-type-options"], status).toBe("nosniff");
      expect(res.headers["x-powered-by"], status).toBeUndefined();
    }
  });
});
