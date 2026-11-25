import { randomBytes } from "node:crypto";
import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigError } from "../../src/config.js";
import { loadHttpConfig } from "../../src/http/config.js";
import {
  VaultIntegrityError,
  VaultUnavailableError,
} from "../../src/vault/index.js";
import {
  jsonResponse,
  rawRequest,
  register,
  startApp,
  type RawResponse,
} from "./helpers.js";

// H14 (SPEC-http-transport.md): canary tokens and keys go through every path.
// None may appear in any log line, anything written to stdout/stderr or the
// console, any response body or header, or any thrown config error.

const rand = () => randomBytes(8).toString("hex");
const CANARY_KEY = `canary-key-${rand()}`;
const CANARY_DETAIL = `canary-detail-${rand()}`;
const UNKNOWN_TOKEN = `xbv1_${randomBytes(32).toString("base64url")}`;
const ACCEPT = "application/json, text/event-stream";

/** The live token is added once it's issued. */
const secrets: string[] = [CANARY_KEY, CANARY_DETAIL, UNKNOWN_TOKEN];
function expectClean(text: string, where: string) {
  for (const secret of secrets) expect(text, where).not.toContain(secret);
}

let output: string[];
beforeEach(() => {
  output = [];
  const capture = (...args: unknown[]) => {
    output.push(format(...args));
  };
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation(capture);
  }
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
      output.push(String(chunk));
      return true;
    });
  }
});

let app: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => {
  await app?.close();
  vi.restoreAllMocks();
  expectClean(output.join("\n"), "console/stdout/stderr");
  if (app) expectClean(app.logs.join("\n"), "app log");
  app = undefined;
});

/**
 * `ownInput`: a value the client itself put in its JSON-RPC body, which the
 * SDK may echo back to that same client (e.g. "Tool <name> not found"). That
 * reaches no one else, so the body may hold it; headers and logs may not.
 */
function expectCleanResponse(
  res: RawResponse,
  where: string,
  ownInput?: string,
) {
  const body = ownInput
    ? res.body.replaceAll(ownInput, "[own input]")
    : res.body;
  expectClean(body, `${where}: body`);
  expectClean(JSON.stringify(res.headers), `${where}: headers`);
}

/** DCM answers depend on the path, so one app covers several DCM failures. */
function dcmResponder({ path }: { path: string }): Response | undefined {
  if (path === "/api/v1/me")
    return new Response(`echo ${CANARY_KEY}`, { status: 401 });
  if (path.startsWith("/api/v1/case/")) {
    return jsonResponse(
      { error: `server echo ${CANARY_KEY} ${CANARY_DETAIL}` },
      500,
    );
  }
  return undefined;
}

async function setup() {
  app = await startApp({ dcmResponder });
  const token = await register(app.vault, 9, CANARY_KEY);
  secrets.push(token);
  const host = new URL(app.url).host;
  const send = (opts: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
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
      ...(opts.body !== undefined && { body: opts.body }),
    });
  return { token, send, vault: app.vault };
}

const rpc = (method: string, params: Record<string, unknown> = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
const tool = (name: string, args: Record<string, unknown> = {}) =>
  rpc("tools/call", { name, arguments: args });

describe("H14: no token or key leaks", () => {
  it("through every MCP path", async () => {
    const { token, send } = await setup();
    const cases: Array<[string, Parameters<typeof send>[0]]> = [
      [
        "initialize",
        {
          body: rpc("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "x", version: "0" },
          }),
        },
      ],
      ["tools/list", { body: rpc("tools/list") }],
      ["tool ok", { body: tool("xbit_list_cases") }],
      ["DCM 401 (H10)", { body: tool("xbit_whoami") }],
      [
        "DCM 500 echoing the key",
        { body: tool("xbit_get_case", { caseId: 1 }) },
      ],
      [
        "unknown token (H3)",
        { path: `/mcp/${UNKNOWN_TOKEN}`, body: rpc("tools/list") },
      ],
      ["405 (H6)", { method: "GET" }],
      [
        "403 wrong Host (H7)",
        { headers: { host: "evil.example" }, body: rpc("tools/list") },
      ],
      [
        "403 foreign Origin (H7)",
        {
          headers: { origin: "https://evil.example" },
          body: rpc("tools/list"),
        },
      ],
      [
        "413 (H8)",
        { body: JSON.stringify({ pad: `${token}${"a".repeat(300 * 1024)}` }) },
      ],
      ["415 (H8)", { headers: { "content-type": "text/plain" }, body: token }],
      [
        "400 invalid JSON echoing the token (H8)",
        { body: `{"x": "${token}", ` },
      ],
      [
        "406 bad Accept",
        { headers: { accept: "text/html" }, body: rpc("tools/list") },
      ],
      [
        "extra segment (H19)",
        { path: `/mcp/${token}/more`, body: rpc("tools/list") },
      ],
      [
        "token in Authorization (H19)",
        {
          path: "/mcp",
          headers: { authorization: `Bearer ${token}` },
          body: rpc("tools/list"),
        },
      ],
      [
        "token in query (H19)",
        {
          path: `/mcp/${UNKNOWN_TOKEN}?token=${token}`,
          body: rpc("tools/list"),
        },
      ],
      [
        "token in cookie (H19)",
        {
          path: "/mcp",
          headers: { cookie: `t=${token}` },
          body: rpc("tools/list"),
        },
      ],
      [
        "mistyped path holding the token",
        { method: "GET", path: `/mpc/${token}` },
      ],
      ["healthz", { method: "GET", path: "/healthz" }],
      ["readyz", { method: "GET", path: "/readyz" }],
    ];
    for (const [name, opts] of cases)
      expectCleanResponse(await send(opts), name);

    // The client's own token inside its JSON-RPC body: may be echoed back to
    // it, but never logged (checked in afterEach) or sent anywhere else.
    const echoes: Array<[string, string]> = [
      ["token as RPC method", rpc(token)],
      ["token as tool name", tool(token)],
      // v1 tool errors name the request path, which holds the argument.
      [
        "token as a tool argument",
        tool("xbit_find_case_by_number", { caseNumber: token }),
      ],
    ];
    for (const [name, body] of echoes)
      expectCleanResponse(await send({ body }), name, token);
  });

  it("when the per-user and per-IP limits trip (H11)", async () => {
    await app?.close();
    app = await startApp({
      config: { rateLimitPerToken: 1, notFoundLimitPerIp: 1 },
    });
    const token = await register(app.vault, 9, CANARY_KEY);
    secrets.push(token);
    const host = new URL(app.url).host;
    const send = (t: string) =>
      rawRequest(app!.url, {
        path: `/mcp/${t}`,
        headers: { host, "content-type": "application/json", accept: ACCEPT },
        body: rpc("tools/list"),
      });
    await send(token);
    expectCleanResponse(await send(token), "per-user 429");
    await send(UNKNOWN_TOKEN);
    await send(UNKNOWN_TOKEN);
    expectCleanResponse(await send(token), "per-IP 429");
  });

  it.each([
    [
      "VaultUnavailableError (H9)",
      () => new VaultUnavailableError({ cause: new Error(CANARY_DETAIL) }),
    ],
    [
      "VaultIntegrityError (H9)",
      () => new VaultIntegrityError({ cause: new Error(CANARY_DETAIL) }),
    ],
    [
      "an unexpected error",
      () => new Error(`boom ${CANARY_DETAIL} ${CANARY_KEY}`),
    ],
    ["a thrown string", () => `thrown ${CANARY_DETAIL}`],
  ])("when resolve fails with %s", async (_name, makeError) => {
    const { send, vault } = await setup();
    vi.spyOn(vault, "resolve").mockRejectedValue(makeError());
    expectCleanResponse(
      await send({ body: rpc("tools/list") }),
      "resolve failure",
    );
  });

  it("when readyz's ping fails", async () => {
    const { send, vault } = await setup();
    vi.spyOn(vault, "ping").mockRejectedValue(new Error(CANARY_DETAIL));
    expectCleanResponse(
      await send({ method: "GET", path: "/readyz" }),
      "readyz",
    );
  });

  it("in startup config errors", () => {
    let err: unknown;
    try {
      loadHttpConfig({
        PUBLIC_BASE_URL: `https://${CANARY_DETAIL}.example/x`,
        DCM_API_KEY: CANARY_KEY,
        DCM_BASE_URL: CANARY_DETAIL,
        VAULT_DB_URL: `mysql://u:${CANARY_DETAIL}@h/db?x=1`,
        VAULT_MASTER_KEYS: CANARY_KEY,
        HTTP_TRUST_PROXY: CANARY_DETAIL,
        PORTAL_UI_DIR: `/${CANARY_DETAIL}`,
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const e = err as Error;
    for (const text of [e.message, e.stack ?? "", String(e), JSON.stringify(e)])
      expectClean(text, "ConfigError");
  });
});
