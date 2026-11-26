import { afterEach, describe, expect, it, vi } from "vitest";
import { VaultUnavailableError } from "../../src/vault/index.js";
import { routeTemplate } from "../../src/http/request-log.js";
import { rawRequest, register, startApp } from "./helpers.js";

const ACCEPT = "application/json, text/event-stream";
const ARG_CANARY = "2026-CF-CANARY-ARG";

type LogLine = Record<string, unknown>;

let app: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

async function setup(config = {}) {
  const raw: string[] = [];
  app = await startApp({ log: (line) => raw.push(line), config });
  const token = await register(app.vault, 42, "k");
  const host = new URL(app.url).host;
  const send = (opts: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }) =>
    rawRequest(app!.url, {
      method: opts.method ?? "POST",
      path: opts.path ?? `/mcp/${token}`,
      headers: {
        host,
        "content-type": "application/json",
        accept: ACCEPT,
        ...opts.headers,
      },
      ...(opts.body !== undefined && {
        body:
          typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
      }),
    });
  /** Waits for the line the finished request writes, then returns all lines. */
  const lines = async (count: number): Promise<LogLine[]> => {
    await expect.poll(() => raw.length).toBeGreaterThanOrEqual(count);
    return raw.map((l) => JSON.parse(l) as LogLine);
  };
  return { token, send, lines, raw, vault: app.vault };
}

const call = (name: string, args: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: { name, arguments: args },
});

describe("H13: request log", () => {
  it("writes one line for a resolved tools/call with user, method and tool", async () => {
    const { send, lines, token } = await setup();
    const res = await send({
      body: call("xbit_get_case", { caseId: 77, note: ARG_CANARY }),
    });
    expect(res.status).toBe(200);

    const [line, ...rest] = await lines(1);
    expect(rest).toEqual([]);
    expect(line).toEqual({
      time: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      level: "info",
      method: "POST",
      route: "/mcp/:token",
      status: 200,
      durationMs: expect.any(Number),
      clientIp: "127.0.0.1",
      dcmUserId: 42,
      rpcMethod: "tools/call",
      tool: "xbit_get_case",
    });
    const text = JSON.stringify(line);
    expect(text).not.toContain(token);
    expect(text).not.toContain(ARG_CANARY);
    expect(text).not.toContain("77");
  });

  it.each([
    [
      "403 wrong Host",
      { headers: { host: "evil.example" } },
      403,
      "/mcp/:token",
    ],
    [
      "404 unknown token",
      { path: `/mcp/xbv1_${"N".repeat(43)}` },
      404,
      "/mcp/:token",
    ],
    ["404 extra segment", { path: "/mcp/abc/def" }, 404, "/mcp/*"],
    ["404 other path", { method: "GET", path: "/some/where?x=1" }, 404, "*"],
    ["405", { method: "GET" }, 405, "/mcp/:token"],
    [
      "413",
      { body: `{"pad":"${"a".repeat(300 * 1024)}"}` },
      413,
      "/mcp/:token",
    ],
    ["415", { headers: { "content-type": "text/plain" } }, 415, "/mcp/:token"],
  ] as const)(
    "writes one line for %s, without user fields",
    async (_name, opts, status, route) => {
      const { send, lines } = await setup();
      const res = await send({
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        ...opts,
      });
      expect(res.status).toBe(status);

      const all = await lines(1);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ status, route, level: "info" });
      for (const key of ["dcmUserId", "rpcMethod", "tool"])
        expect(all[0]).not.toHaveProperty(key);
    },
  );

  it("writes a level=error line for a 503", async () => {
    const { send, lines, vault } = await setup();
    vi.spyOn(vault, "resolve").mockRejectedValue(new VaultUnavailableError());
    expect(
      (await send({ body: { jsonrpc: "2.0", id: 1, method: "tools/list" } }))
        .status,
    ).toBe(503);
    expect(await lines(1)).toEqual([
      expect.objectContaining({ status: 503, level: "error" }),
    ]);
  });

  it("writes one line for a 429", async () => {
    const { send, lines } = await setup({ rateLimitPerToken: 1 });
    const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    await send({ body });
    expect((await send({ body })).status).toBe(429);
    const all = await lines(2);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({
      status: 429,
      route: "/mcp/:token",
      dcmUserId: 42,
    });
  });

  it("never logs a token sent as the JSON-RPC method or tool name", async () => {
    const { send, lines, token } = await setup();
    await send({ body: { jsonrpc: "2.0", id: 1, method: token } });
    await send({ body: call(token, {}) });
    const all = await lines(2);
    expect(all[0]).toMatchObject({ rpcMethod: "other" });
    expect(all[1]).toMatchObject({ rpcMethod: "tools/call", tool: "other" });
    expect(JSON.stringify(all)).not.toContain(token);
  });

  it("logs a batch as rpcMethod=batch", async () => {
    const { send, lines } = await setup();
    await send({
      body: [
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
      ],
    });
    expect((await lines(1))[0]).toMatchObject({ rpcMethod: "batch" });
  });

  it("never has url, headers, params or arguments keys", async () => {
    const { send, lines } = await setup();
    await send({ body: call("xbit_get_case", { caseId: 1 }) });
    await send({ method: "GET", path: "/x" });
    for (const line of await lines(2)) {
      for (const key of [
        "url",
        "path",
        "originalUrl",
        "headers",
        "params",
        "query",
        "body",
        "arguments",
      ]) {
        expect(line).not.toHaveProperty(key);
      }
    }
  });
});

describe("H13: routeTemplate for portal-api paths (SPEC-portal-api P12)", () => {
  it.each([
    ["/api/v1/registration", "/api/v1/registration"],
    ["/api/v1/registration/status", "/api/v1/registration/status"],
    ["/api/v1/registration/reissue", "/api/v1/registration/reissue"],
    ["/api/v1/registration/revoke", "/api/v1/registration/revoke"],
    ["/api/v1/registration/", "/api/*"],
    ["/api/v1/registration/status/", "/api/*"],
    ["/API/v1/registration", "/api/*"],
    ["/api/V1/registration", "/api/*"],
    ["/api/v1/registration/x", "/api/*"],
    ["/api/v1/registration/revoke/x", "/api/*"],
    ["/api", "/api/*"],
    ["/API", "/api/*"],
    ["/api/v1/registration-secret", "/api/*"],
  ])("%s → %s", (path, template) => {
    expect(routeTemplate(path)).toBe(template);
  });
});
