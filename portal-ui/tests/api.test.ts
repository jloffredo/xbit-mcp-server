import { afterEach, describe, expect, test, vi } from "vitest";
import {
  API_ERROR_CODES,
  callApi,
  type Action,
  type ApiResult,
  type FetchFn,
} from "../src/api";
import { isPlausibleKey } from "../src/validate";

const CANARY = "CANARY-7f3a91";
const ACCOUNT = { dcmUserId: 42, username: "ana" };
const MCP_URL = "https://mcp.example/mcp/tok123";
const TIMESTAMPS = {
  createdAt: "2026-11-01T10:00:00.000Z",
  keyUpdatedAt: "2026-11-02T10:00:00.000Z",
  tokenIssuedAt: "2026-11-03T10:00:00.000Z",
  lastUsedAt: null,
  expiresAt: "2027-11-01T10:00:00.000Z",
};

interface Call {
  url: string;
  init: RequestInit;
}

function stub(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): { fetchFn: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    return new Response(status === 204 ? null : text, { status, headers });
  };
  return { fetchFn, calls };
}

async function run(
  action: Action,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): Promise<ApiResult> {
  return callApi(action, "k", stub(status, body, headers).fetchFn);
}

describe("U8: isPlausibleKey", () => {
  test.each(["k", "!", "~", "a".repeat(1024), "abc-DEF_123.xyz"])(
    "accepts %j",
    (key) => expect(isPlausibleKey(key)).toBe(true),
  );
  test.each(["", "a".repeat(1025), "a b", "a\tb", "a\u0000b", "clé", "ключ"])(
    "rejects %j",
    (key) => expect(isPlausibleKey(key)).toBe(false),
  );
});

describe("U9: request shape", () => {
  test.each([
    ["register", "/api/v1/registration"],
    ["status", "/api/v1/registration/status"],
    ["reissue", "/api/v1/registration/reissue"],
    ["revoke", "/api/v1/registration/revoke"],
  ] as const)("%s posts {apiKey} to %s", async (action, path) => {
    const { fetchFn, calls } = stub(500, "");
    await callApi(action, "k", fetchFn);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(path);
    expect(call?.init).toEqual({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"apiKey":"k"}',
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
  });
});

test("U9: without fetchFn, callApi uses the global fetch", async () => {
  const global = vi.fn<FetchFn>(async () => new Response("", { status: 500 }));
  vi.stubGlobal("fetch", global);
  expect(await callApi("status", "k")).toEqual({
    ok: false,
    error: "unexpected_response",
  });
  expect(global).toHaveBeenCalledOnce();
  expect(global.mock.calls[0]?.[0]).toBe("/api/v1/registration/status");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("U9: success bodies", () => {
  test("201 created", async () => {
    expect(
      await run("register", 201, {
        status: "created",
        ...ACCOUNT,
        mcpUrl: MCP_URL,
      }),
    ).toEqual({
      ok: true,
      body: { kind: "created", ...ACCOUNT, mcpUrl: MCP_URL },
    });
  });

  test("200 updated", async () => {
    expect(
      await run("register", 200, { status: "updated", ...ACCOUNT }),
    ).toEqual({ ok: true, body: { kind: "updated", ...ACCOUNT } });
  });

  test("200 reissued", async () => {
    expect(
      await run("reissue", 200, {
        status: "reissued",
        ...ACCOUNT,
        mcpUrl: MCP_URL,
      }),
    ).toEqual({
      ok: true,
      body: { kind: "reissued", ...ACCOUNT, mcpUrl: MCP_URL },
    });
  });

  test("200 revoked", async () => {
    expect(await run("revoke", 200, { status: "revoked", ...ACCOUNT })).toEqual(
      { ok: true, body: { kind: "revoked", ...ACCOUNT } },
    );
  });

  test("200 registered: true, with lastUsedAt null and set", async () => {
    expect(
      await run("status", 200, { registered: true, ...ACCOUNT, ...TIMESTAMPS }),
    ).toEqual({
      ok: true,
      body: {
        kind: "status",
        ...ACCOUNT,
        registered: true,
        timestamps: TIMESTAMPS,
      },
    });
    const used = { ...TIMESTAMPS, lastUsedAt: "2026-11-04T10:00:00.000Z" };
    expect(
      await run("status", 200, { registered: true, ...ACCOUNT, ...used }),
    ).toMatchObject({ ok: true, body: { timestamps: used } });
  });

  test("200 registered: false", async () => {
    expect(await run("status", 200, { registered: false, ...ACCOUNT })).toEqual(
      {
        ok: true,
        body: { kind: "status", ...ACCOUNT, registered: false },
      },
    );
  });

  test("extra fields are dropped", async () => {
    const result = await run("register", 201, {
      status: "created",
      ...ACCOUNT,
      mcpUrl: MCP_URL,
      apiKey: CANARY,
      token: CANARY,
    });
    expect(result).toEqual({
      ok: true,
      body: { kind: "created", ...ACCOUNT, mcpUrl: MCP_URL },
    });
    expect(JSON.stringify(result)).not.toContain(CANARY);
  });
});

describe("U9: 2xx bodies outside the contract → unexpected_response", () => {
  const bad: [string, Action, number, unknown][] = [
    ["non-JSON 200", "register", 200, "<html>ok</html>"],
    ["empty 200", "status", 200, ""],
    [
      "a 201 with no mcpUrl",
      "register",
      201,
      { status: "created", ...ACCOUNT },
    ],
    [
      "a 201 with a javascript: mcpUrl",
      "register",
      201,
      { status: "created", ...ACCOUNT, mcpUrl: "javascript:alert(1)" },
    ],
    [
      "created with 200",
      "register",
      200,
      { status: "created", ...ACCOUNT, mcpUrl: MCP_URL },
    ],
    ["updated with 201", "register", 201, { status: "updated", ...ACCOUNT }],
    [
      "reissue answered as created",
      "reissue",
      200,
      { status: "created", ...ACCOUNT, mcpUrl: MCP_URL },
    ],
    ["revoke with 201", "revoke", 201, { status: "revoked", ...ACCOUNT }],
    [
      "a string dcmUserId",
      "revoke",
      200,
      { status: "revoked", dcmUserId: "42", username: "ana" },
    ],
    [
      "an empty username",
      "revoke",
      200,
      { status: "revoked", dcmUserId: 42, username: "" },
    ],
    ["an array", "revoke", 200, [ACCOUNT]],
    ["status 201", "status", 201, { registered: false, ...ACCOUNT }],
    ["registered missing", "status", 200, { ...ACCOUNT, ...TIMESTAMPS }],
    [
      "a timestamp missing",
      "status",
      200,
      { registered: true, ...ACCOUNT, ...TIMESTAMPS, expiresAt: undefined },
    ],
    [
      "a timestamp that isn't a date",
      "status",
      200,
      { registered: true, ...ACCOUNT, ...TIMESTAMPS, createdAt: "soon" },
    ],
  ];
  test.each(bad)("%s", async (_name, action, status, body) => {
    expect(await run(action, status, body)).toEqual({
      ok: false,
      error: "unexpected_response",
    });
  });
});

describe("U9: error mapping", () => {
  const STATUS: Record<(typeof API_ERROR_CODES)[number], number> = {
    malformed_json: 400,
    invalid_request: 400,
    key_rejected: 401,
    account_inactive: 403,
    not_registered: 404,
    not_found: 404,
    method_not_allowed: 405,
    body_too_large: 413,
    unsupported_media: 415,
    rate_limited: 429,
    internal: 500,
    dcm_unavailable: 502,
    vault_unavailable: 503,
  };

  test.each(API_ERROR_CODES)("%s maps to itself", async (code) => {
    const result = await run("register", STATUS[code], {
      error: { code, message: CANARY },
    });
    expect(result).toEqual({ ok: false, error: code });
    expect(JSON.stringify(result)).not.toContain(CANARY);
  });

  test.each([
    [
      "a JSON-RPC 403",
      403,
      { jsonrpc: "2.0", error: { code: -32000, message: CANARY }, id: null },
      "blocked",
    ],
    ["a codeless 429", 429, "", "rate_limited"],
    ["an HTML 502", 502, `<html>${CANARY}</html>`, "server_error"],
    ["an empty 503", 503, "", "server_error"],
    ["a 504", 504, "", "server_error"],
    ["an empty 500", 500, "", "unexpected_response"],
    [
      "an unknown code on 400",
      400,
      { error: { code: CANARY } },
      "unexpected_response",
    ],
    [
      "a prototype key as code",
      403,
      { error: { code: "constructor" } },
      "blocked",
    ],
    ["a non-string code", 404, { error: { code: 404 } }, "unexpected_response"],
  ])("%s → %s", async (_name, status, body, error) => {
    const result = await run("status", status, body);
    expect(result).toEqual({ ok: false, error });
    expect(JSON.stringify(result)).not.toContain(CANARY);
  });

  test("a rejected fetch → network", async () => {
    const fetchFn: FetchFn = () => Promise.reject(new TypeError(CANARY));
    const result = await callApi("revoke", "k", fetchFn);
    expect(result).toEqual({ ok: false, error: "network" });
  });

  test("a body that fails to read is treated as no body", async () => {
    const fetchFn: FetchFn = async () => {
      const res = new Response("", { status: 502 });
      res.text = () => Promise.reject(new Error(CANARY));
      return res;
    };
    expect(await callApi("status", "k", fetchFn)).toEqual({
      ok: false,
      error: "server_error",
    });
  });

  test.each([
    ["30", 30],
    [" 5 ", 5],
    ["0", 0],
  ])("Retry-After %j → %d", async (header, seconds) => {
    expect(
      await run(
        "register",
        429,
        { error: { code: "rate_limited", message: "x" } },
        { "Retry-After": header },
      ),
    ).toEqual({ ok: false, error: "rate_limited", retryAfterSec: seconds });
  });

  test.each(["soon", "Wed, 21 Oct 2026 07:28:00 GMT", "1.5", "-1", ""])(
    "Retry-After %j → no wait",
    async (header) => {
      expect(
        await run(
          "register",
          503,
          { error: { code: "vault_unavailable" } },
          {
            "Retry-After": header,
          },
        ),
      ).toEqual({ ok: false, error: "vault_unavailable" });
    },
  );
});
