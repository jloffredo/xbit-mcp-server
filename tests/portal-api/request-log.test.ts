import { afterEach, describe, expect, it } from "vitest";
import { jsonResponse, rawRequest } from "../http/helpers.js";
import { ME_USER, meResponse, startPortal } from "./helpers.js";

const GOOD = "dcm-key-LOG-good-5a5a";
const BAD = "dcm-key-LOG-bad-6b6b";
const DOWN = "dcm-key-LOG-down-7c7c";
const BASE = "/api/v1/registration";

type LogLine = Record<string, unknown>;

let portal: Awaited<ReturnType<typeof startPortal>> | undefined;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
});

async function start() {
  portal = await startPortal({ limits: { perIp: 1000 } });
  portal.setMe((req) =>
    req.apiKey === GOOD
      ? meResponse()
      : req.apiKey === BAD
        ? jsonResponse({ message: `DCM-BODY-CANARY ${BAD}` }, 401)
        : jsonResponse({ message: `DCM-BODY-CANARY ${DOWN}` }, 500),
  );
  return portal;
}

type Portal = Awaited<ReturnType<typeof startPortal>>;

async function send(
  p: Portal,
  opts: { method?: string; path: string; type?: string; body?: string },
) {
  const res = await rawRequest(p.url, {
    method: opts.method ?? "POST",
    path: opts.path,
    headers: {
      host: new URL(p.url).host,
      "content-type": opts.type ?? "application/json",
    },
    ...(opts.body !== undefined && { body: opts.body }),
  });
  return res;
}

const body = (apiKey: string) => JSON.stringify({ apiKey });

describe("P12: request log", () => {
  it("P12: one line per request with route, status, apiOutcome, and dcmUserId only after the key is verified; nothing secret", async () => {
    const p = await start();
    const responses: string[] = [];
    const cases: Array<{
      req: Parameters<typeof send>[1];
      want: LogLine;
    }> = [
      {
        req: { path: BASE, body: body(GOOD) },
        want: {
          route: BASE,
          status: 201,
          apiOutcome: "ok",
          dcmUserId: ME_USER.id,
        },
      },
      {
        req: { path: `${BASE}/status`, body: body(GOOD) },
        want: {
          route: `${BASE}/status`,
          status: 200,
          apiOutcome: "ok",
          dcmUserId: ME_USER.id,
        },
      },
      {
        req: { path: `${BASE}/reissue`, body: body(GOOD) },
        want: {
          route: `${BASE}/reissue`,
          status: 200,
          apiOutcome: "ok",
          dcmUserId: ME_USER.id,
        },
      },
      {
        req: { path: `${BASE}/revoke`, body: body(GOOD) },
        want: {
          route: `${BASE}/revoke`,
          status: 200,
          apiOutcome: "ok",
          dcmUserId: ME_USER.id,
        },
      },
      {
        req: { path: `${BASE}/revoke`, body: body(GOOD) },
        want: {
          route: `${BASE}/revoke`,
          status: 404,
          apiOutcome: "not_registered",
          dcmUserId: ME_USER.id,
        },
      },
      {
        req: { path: BASE, body: body(BAD) },
        want: { route: BASE, status: 401, apiOutcome: "key_rejected" },
      },
      {
        req: { path: `${BASE}/status`, body: body(DOWN) },
        want: {
          route: `${BASE}/status`,
          status: 502,
          apiOutcome: "dcm_unavailable",
        },
      },
      {
        req: {
          path: BASE,
          body: JSON.stringify({ apiKey: GOOD, extra: GOOD }),
        },
        want: { route: BASE, status: 400, apiOutcome: "invalid_request" },
      },
      {
        req: { path: BASE, body: `{"apiKey":"${GOOD}"` },
        want: { route: BASE, status: 400, apiOutcome: "malformed_json" },
      },
      {
        req: { path: BASE, type: "text/plain", body: GOOD },
        want: { route: BASE, status: 415, apiOutcome: "unsupported_media" },
      },
      {
        req: { method: "GET", path: `${BASE}/status` },
        want: {
          route: `${BASE}/status`,
          status: 405,
          apiOutcome: "method_not_allowed",
        },
      },
      {
        req: { path: `${BASE}/`, body: body(GOOD) },
        want: { route: "/api/*", status: 404, apiOutcome: "not_found" },
      },
      {
        req: { path: "/API/v1/registration", body: body(GOOD) },
        want: { route: "/api/*", status: 404, apiOutcome: "not_found" },
      },
      {
        req: { path: `${BASE}/x`, body: body(GOOD) },
        want: { route: "/api/*", status: 404, apiOutcome: "not_found" },
      },
      {
        req: { path: `${BASE}?apiKey=${GOOD}`, body: "{}" },
        want: { route: BASE, status: 400, apiOutcome: "invalid_request" },
      },
    ];

    for (const [i, { req, want }] of cases.entries()) {
      const res = await send(p, req);
      responses.push(res.body);
      expect(res.status, `case ${i}`).toBe(want.status);
      await expect.poll(() => p.logs.length).toBe(i + 1);
      const line = JSON.parse(p.logs[i]!) as LogLine;
      expect(line, `case ${i}`).toMatchObject({
        ...want,
        method: req.method ?? "POST",
      });
      if (!("dcmUserId" in want))
        expect(line, `case ${i}`).not.toHaveProperty("dcmUserId");
      expect(line).not.toHaveProperty("rpcMethod");
    }
    expect(p.logs).toHaveLength(cases.length);

    // The tokens issued above (register and reissue).
    const tokens = responses
      .map((r) => (JSON.parse(r) as { mcpUrl?: string }).mcpUrl)
      .filter((u): u is string => typeof u === "string")
      .map((u) => u.slice(u.lastIndexOf("/") + 1));
    expect(tokens).toHaveLength(2);

    const secrets = [
      GOOD,
      BAD,
      DOWN,
      ...tokens,
      ME_USER.username,
      ME_USER.first_name,
      ME_USER.last_name,
      ME_USER.email,
      "apiKey",
      "DCM-BODY-CANARY",
    ];
    for (const line of p.logs) {
      for (const s of secrets) expect(line).not.toContain(s);
    }
  });
});
