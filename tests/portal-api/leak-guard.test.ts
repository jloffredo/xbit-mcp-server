import { randomBytes } from "node:crypto";
import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyKey } from "../../src/portal-api/verify-key.js";
import {
  VaultIntegrityError,
  VaultUnavailableError,
} from "../../src/vault/index.js";
import {
  DCM_BASE_URL,
  createDcmStub,
  jsonResponse,
  rawRequest,
  type DcmResponder,
  type RawResponse,
} from "../http/helpers.js";
import { ME_USER, meResponse, startPortal } from "./helpers.js";

// P13 (SPEC-portal-api.md): canary keys, and the tokens issued for them,
// go through every path in P1–P12. None may appear in any log line,
// anything written to stdout/stderr or the console, any response header, or
// any response body, except a token inside mcpUrl on 201 and reissue bodies.
// The DCM stub echoes the key it was sent in every error body.

const rand = () => randomBytes(8).toString("hex");
const GOOD = `canary-good-${rand()}`;
const GOOD_2 = `canary-good2-${rand()}`;
const REJECTED = `canary-rejected-${rand()}`;
const FORBIDDEN = `canary-forbidden-${rand()}`;
const INACTIVE = `canary-inactive-${rand()}`;
const DOWN = `canary-down-${rand()}`;
const SHAPE = `canary-shape-${rand()}`;
const HANG = `canary-hang-${rand()}`;
const DETAIL = `canary-detail-${rand()}`;

const PATHS = [
  "/api/v1/registration",
  "/api/v1/registration/status",
  "/api/v1/registration/reissue",
  "/api/v1/registration/revoke",
];
const [REGISTER, STATUS, REISSUE, REVOKE] = PATHS as [
  string,
  string,
  string,
  string,
];

/** Issued tokens are added as they appear. */
const secrets: string[] = [
  GOOD,
  GOOD_2,
  REJECTED,
  FORBIDDEN,
  INACTIVE,
  DOWN,
  SHAPE,
  HANG,
  DETAIL,
];
function expectClean(text: string, where: string) {
  for (const secret of secrets) expect(text, where).not.toContain(secret);
}

/** Every DCM failure body holds the key it was sent. */
const dcmMe: DcmResponder = (req, signal) => {
  const key = req.apiKey ?? "";
  const echo = (status: number) =>
    jsonResponse({ message: `echo ${key}`, key }, status);
  switch (key) {
    case GOOD:
    case GOOD_2:
      return meResponse();
    case REJECTED:
      return echo(401);
    case FORBIDDEN:
      return echo(403);
    case INACTIVE:
      return meResponse({ ...ME_USER, active: false, note: key });
    case DOWN:
      return echo(500);
    case SHAPE:
      return jsonResponse({ data: { id: "x", username: key } });
    case HANG:
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () =>
          reject(new Error(`aborted ${key}`)),
        ),
      );
  }
  return echo(418);
};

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

type Portal = Awaited<ReturnType<typeof startPortal>>;
let portal: Portal | undefined;
afterEach(async () => {
  // Reset first, so a failure here isn't repeated by the next test.
  const done = portal;
  portal = undefined;
  await done?.close();
  vi.restoreAllMocks();
  expectClean(output.join("\n"), "console/stdout/stderr");
  if (done) expectClean(done.logs.join("\n"), "app log");
});

async function start(limits: { perIp?: number; keyRejectPerIp?: number } = {}) {
  portal = await startPortal({ limits: { perIp: 10_000, ...limits } });
  portal.setMe(dcmMe);
  return portal;
}

interface SendOptions {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | null;
}

function sender(p: Portal) {
  return (opts: SendOptions = {}) =>
    rawRequest(p.url, {
      method: opts.method ?? "POST",
      path: opts.path ?? REGISTER,
      headers: {
        host: new URL(p.url).host,
        "content-type": "application/json",
        ...opts.headers,
      },
      ...(opts.body !== null && opts.body !== undefined && { body: opts.body }),
    });
}

const key = (apiKey: unknown) => JSON.stringify({ apiKey });

/** Headers and body must be clean. */
function expectCleanResponse(res: RawResponse, where: string) {
  expectClean(JSON.stringify(res.headers), `${where}: headers`);
  expectClean(res.body, `${where}: body`);
}

/**
 * A 201 or reissue body: mcpUrl must be `<origin>/mcp/<token>`, the token is
 * recorded as a secret, and everything else in the response must be clean.
 */
function takeToken(p: Portal, res: RawResponse, where: string): string {
  const body = JSON.parse(res.body) as Record<string, unknown>;
  const match = /^(.*)\/mcp\/([A-Za-z0-9_-]+)$/.exec(String(body.mcpUrl));
  expect(match?.[1], where).toBe(p.url);
  const token = match![2]!;
  secrets.push(token);
  const { mcpUrl: _mcpUrl, ...rest } = body;
  expectClean(JSON.stringify(rest), `${where}: body without mcpUrl`);
  expectClean(JSON.stringify(res.headers), `${where}: headers`);
  return token;
}

describe("P13: no key or token leaks", () => {
  it("through every portal path in P1–P12", async () => {
    const p = await start();
    const send = sender(p);

    // P1–P5, with the tokens they issue.
    let res = await send({ path: STATUS, body: key(GOOD) });
    expect(res.status).toBe(200);
    expectCleanResponse(res, "status, not registered (P5)");

    res = await send({ body: key(`  ${GOOD}\t`) });
    expect(res.status).toBe(201);
    const first = takeToken(p, res, "register (P1)");

    res = await send({ body: key(GOOD_2) });
    expect(res.status).toBe(200);
    expectCleanResponse(res, "replace (P2)");

    res = await send({ path: STATUS, body: key(GOOD) });
    expectCleanResponse(res, "status, registered (P5)");

    res = await send({ path: REISSUE, body: key(GOOD) });
    expect(res.status).toBe(200);
    const second = takeToken(p, res, "reissue (P3)");
    expect(second).not.toBe(first);

    // The MCP URLs themselves: the old one 404s, the new one works.
    const mcp = (token: string) =>
      send({
        path: `/mcp/${token}`,
        headers: { accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      });
    expectCleanResponse(await mcp(first), "old URL after reissue");
    expect((await mcp(second)).status).toBe(200);

    res = await send({ path: REVOKE, body: key(GOOD) });
    expect(res.status).toBe(200);
    expectCleanResponse(res, "revoke (P4)");
    expectCleanResponse(
      await send({ path: REVOKE, body: key(GOOD) }),
      "revoke again (P4)",
    );
    expectCleanResponse(
      await send({ path: REISSUE, body: key(GOOD) }),
      "reissue, not registered (P3)",
    );

    const cases: Array<[string, SendOptions]> = [
      // P6: every DCM failure, each echoing the key.
      ...PATHS.map((path): [string, SendOptions] => [
        `DCM 401 on ${path}`,
        { path, body: key(REJECTED) },
      ]),
      ["DCM 403", { body: key(FORBIDDEN) }],
      ["inactive account", { body: key(INACTIVE) }],
      ["DCM 500", { body: key(DOWN) }],
      ["DCM 418", { body: key(`${DETAIL}-other`) }],
      ["unusable /me shape", { body: key(SHAPE) }],
      ["DCM timeout", { body: key(HANG) }],
      // P7: every malformed form, each holding a canary.
      ["malformed JSON", { body: `{"apiKey": "${GOOD}", ` }],
      ["extra field", { body: JSON.stringify({ apiKey: GOOD, x: DETAIL }) }],
      ["array", { body: JSON.stringify([GOOD]) }],
      ["null", { body: "null" }],
      ["number", { body: "5" }],
      ["string body", { body: JSON.stringify(GOOD) }],
      ["empty key", { body: key("") }],
      ["whitespace key", { body: key("   ") }],
      ["inner space", { body: key(`${GOOD} ${DETAIL}`) }],
      ["control character", { body: key(`${GOOD}\u0007`) }],
      ["non-ASCII", { body: key(`${GOOD}é`) }],
      ["1025 characters", { body: key(`${GOOD}${"a".repeat(1025)}`) }],
      ["key not a string", { body: JSON.stringify({ apiKey: [GOOD] }) }],
      ["413", { body: key(`${GOOD}${"a".repeat(5 * 1024)}`) }],
      [
        "415 text/plain",
        { headers: { "content-type": "text/plain" }, body: GOOD },
      ],
      [
        "415 form",
        {
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: `apiKey=${GOOD}`,
        },
      ],
      [
        "unsupported charset",
        {
          headers: { "content-type": "application/json; charset=latin-9" },
          body: key(GOOD),
        },
      ],
      [
        "unsupported encoding",
        {
          headers: { "content-encoding": "x-unknown" },
          body: key(GOOD),
        },
      ],
      // P8: the key everywhere but the body.
      ["key in query", { path: `${REGISTER}?apiKey=${GOOD}`, body: "{}" }],
      [
        "key in api-key query",
        { path: `${REGISTER}?api-key=${GOOD}`, body: "{}" },
      ],
      ["key in api-key header", { headers: { "api-key": GOOD }, body: "{}" }],
      [
        "key in Authorization",
        { headers: { authorization: `Bearer ${GOOD}` }, body: "{}" },
      ],
      ["key in cookie", { headers: { cookie: `apiKey=${GOOD}` }, body: "{}" }],
      // 404, 405 and the Host/Origin guard.
      ...PATHS.flatMap((path) =>
        ["GET", "PUT", "DELETE", "OPTIONS"].map(
          (method): [string, SendOptions] => [
            `${method} ${path}`,
            { method, path: `${path}?apiKey=${GOOD}`, body: null },
          ],
        ),
      ),
      ["404 holding the key", { path: `/api/v1/${GOOD}`, body: key(GOOD) }],
      ["404 other case", { path: "/API/v1/registration", body: key(GOOD) }],
      ["404 trailing slash", { path: `${REGISTER}/`, body: key(GOOD) }],
      [
        "403 foreign Origin",
        { headers: { origin: "https://evil.example" }, body: key(GOOD) },
      ],
      [
        "403 foreign Host",
        { headers: { host: "evil.example" }, body: key(GOOD) },
      ],
    ];
    for (const [name, opts] of cases)
      expectCleanResponse(await send(opts), name);
  });

  it("when the request and rejected-key limits trip (P9)", async () => {
    const p = await start({ perIp: 1000, keyRejectPerIp: 2 });
    const send = sender(p);
    for (let i = 0; i < 3; i++)
      expectCleanResponse(await send({ body: key(REJECTED) }), `rejected ${i}`);
    const blocked = await send({ body: key(GOOD) });
    expect(blocked.status).toBe(429);
    expectCleanResponse(blocked, "blocked valid key");

    await portal?.close();
    const q = await start({ perIp: 1 });
    const sendQ = sender(q);
    await sendQ({ body: key(GOOD) });
    const limited = await sendQ({ body: key(GOOD) });
    expect(limited.status).toBe(429);
    expectCleanResponse(limited, "per-IP 429");
  });

  it.each([
    [
      "VaultUnavailableError",
      () =>
        new VaultUnavailableError({ cause: new Error(`${DETAIL} ${GOOD}`) }),
    ],
    [
      "VaultIntegrityError",
      () => new VaultIntegrityError({ cause: new Error(`${DETAIL} ${GOOD}`) }),
    ],
    ["an unexpected error", () => new Error(`boom ${DETAIL} ${GOOD}`)],
    ["a thrown string", () => `thrown ${DETAIL} ${GOOD}`],
  ])("when the vault fails with %s", async (_name, makeError) => {
    const p = await start();
    const send = sender(p);
    for (const method of [
      "upsertKey",
      "status",
      "reissueToken",
      "revoke",
    ] as const)
      vi.spyOn(p.vault, method).mockRejectedValue(makeError());
    for (const path of PATHS)
      expectCleanResponse(await send({ path, body: key(GOOD) }), path);
  });

  it("in every error verifyKey throws: message, stack, String(err) and JSON", async () => {
    const dcm = createDcmStub(dcmMe);
    for (const apiKey of [REJECTED, FORBIDDEN, INACTIVE, DOWN, SHAPE, HANG]) {
      const err: unknown = await verifyKey(
        { baseUrl: DCM_BASE_URL, timeoutMs: 100, fetch: dcm.fetch },
        apiKey,
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err, apiKey).toBeInstanceOf(Error);
      const e = err as Error;
      for (const text of [
        e.message,
        e.stack ?? "",
        String(e),
        JSON.stringify(e),
        format(e),
      ])
        expectClean(text, `verifyKey(${apiKey.split("-")[1]})`);
    }
    expect(dcm.requests.map((r) => r.apiKey)).toContain(REJECTED);
  });
});
