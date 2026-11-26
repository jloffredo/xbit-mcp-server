import { afterEach, describe, expect, it, vi } from "vitest";
import { rawRequest } from "../http/helpers.js";
import { startPortal } from "./helpers.js";

const KEY = "dcm-key-I-0a1b2c";
const PATHS = [
  "/api/v1/registration",
  "/api/v1/registration/status",
  "/api/v1/registration/reissue",
  "/api/v1/registration/revoke",
];
const REGISTER = PATHS[0]!;

const INVALID = {
  error: {
    code: "invalid_request",
    message:
      "Send a JSON object with one field, apiKey, holding your DCM API key.",
  },
};

let portal: Awaited<ReturnType<typeof startPortal>> | undefined;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
});

async function start() {
  portal = await startPortal();
  return portal;
}

type Portal = Awaited<ReturnType<typeof startPortal>>;

async function raw(
  p: Portal,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
  },
) {
  const res = await rawRequest(p.url, {
    method: options.method ?? "POST",
    path: options.path ?? REGISTER,
    headers: { host: new URL(p.url).host, ...options.headers },
    ...(options.body !== undefined && { body: options.body }),
  });
  let body: unknown = res.body;
  try {
    body = JSON.parse(res.body);
  } catch {
    // keep the text
  }
  return { ...res, json: body };
}

const json = { "content-type": "application/json" };
const codeOf = (r: { json: unknown }) =>
  (r.json as { error?: { code?: string } }).error?.code;

describe("P7: body schema", () => {
  it.each([
    ["an extra field", { apiKey: KEY, other: 1 }],
    ["an array", [{ apiKey: KEY }]],
    ["null", null],
    ["a number", 5],
    ["apiKey as a number", { apiKey: 5 }],
    ["apiKey null", { apiKey: null }],
    ["a missing apiKey", {}],
    ["an empty string", { apiKey: "" }],
    ["whitespace only", { apiKey: "   " }],
    ["an inner space", { apiKey: "abc def" }],
    ["an inner tab", { apiKey: "abc\tdef" }],
    ["a control character", { apiKey: "abc\u0001def" }],
    ["DEL", { apiKey: "abc\u007fdef" }],
    ["a non-ASCII character", { apiKey: "abcédef" }],
    ["1025 characters", { apiKey: "a".repeat(1025) }],
  ])(
    "P7: %s → 400 invalid_request, and DCM isn't called",
    async (_name, body) => {
      const p = await start();
      const res = await p.post(REGISTER, JSON.stringify(body));
      expect(res.status).toBe(400);
      expect(res.body).toStrictEqual(INVALID);
      expect(p.dcmRequests).toEqual([]);
    },
  );

  it("P7: 1024 visible ASCII characters are accepted", async () => {
    const p = await start();
    const key = "!~".repeat(512);
    const res = await p.post(REGISTER, { apiKey: key });
    expect(res.status).toBe(201);
    expect(p.dcmRequests[0]?.apiKey).toBe(key);
  });

  it("P7: surrounding whitespace is trimmed, and DCM receives the trimmed key", async () => {
    const p = await start();
    const res = await p.post(REGISTER, { apiKey: ` \t${KEY}\n ` });
    expect(res.status).toBe(201);
    expect(p.dcmRequests).toEqual([
      { method: "GET", path: "/api/v1/me", apiKey: KEY },
    ]);
  });

  it("P7: a validation error never quotes the submitted value", async () => {
    const p = await start();
    const res = await p.post(REGISTER, { apiKey: `${KEY} x`, [KEY]: 1 });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain(KEY);
  });
});

describe("P7: parse, size and content type", () => {
  it("P7: bad JSON → 400 malformed_json, without quoting the input", async () => {
    const p = await start();
    const res = await raw(p, { headers: json, body: `{"apiKey":"${KEY}"` });
    expect(res.status).toBe(400);
    expect(res.json).toStrictEqual({
      error: {
        code: "malformed_json",
        message: "Request body is not valid JSON.",
      },
    });
    expect(res.body).not.toContain(KEY);
  });

  it("P7: a body over 4 KiB → 413 body_too_large", async () => {
    const p = await start();
    const res = await raw(p, {
      headers: json,
      body: JSON.stringify({ apiKey: "a".repeat(5000) }),
    });
    expect(res.status).toBe(413);
    expect(res.json).toStrictEqual({
      error: { code: "body_too_large", message: "Request body is too large." },
    });
  });

  it("P7: application/json with a utf-8 charset is accepted", async () => {
    const p = await start();
    const res = await raw(p, {
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ apiKey: KEY }),
    });
    expect(res.status).toBe(201);
  });

  it.each([
    ["text/plain", { "content-type": "text/plain" }],
    ["a form body", { "content-type": "application/x-www-form-urlencoded" }],
    ["a JSON-like type", { "content-type": "application/vnd.api+json" }],
    ["no content type", {}],
  ])("P7: %s → 415 unsupported_media", async (_name, headers) => {
    const p = await start();
    const res = await raw(p, { headers, body: `apiKey=${KEY}` });
    expect(res.status).toBe(415);
    expect(res.json).toStrictEqual({
      error: {
        code: "unsupported_media",
        message: "Send Content-Type: application/json.",
      },
    });
    expect(p.dcmRequests).toEqual([]);
  });

  it("P7: the content type is checked before the size (an oversized text/plain body → 415)", async () => {
    const p = await start();
    const res = await raw(p, {
      headers: { "content-type": "text/plain" },
      body: "a".repeat(10_000),
    });
    expect(res.status).toBe(415);
  });
});

describe("P8: key placement", () => {
  it.each([
    ["?apiKey=", { path: `${REGISTER}?apiKey=${KEY}`, headers: {} }],
    ["?api-key=", { path: `${REGISTER}?api-key=${KEY}`, headers: {} }],
    ["an api-key header", { headers: { "api-key": KEY } }],
    ["Authorization: Bearer", { headers: { authorization: `Bearer ${KEY}` } }],
    ["a cookie", { headers: { cookie: `apiKey=${KEY}` } }],
  ])(
    "P8: a key sent only as %s → 400, and DCM isn't called",
    async (_name, where) => {
      const p = await start();
      for (const body of ["{}", ""]) {
        const res = await raw(p, {
          ...where,
          headers: { ...json, ...where.headers },
          body,
        });
        expect(res.status).toBe(400);
        expect(res.body).not.toContain(KEY);
      }
      expect(p.dcmRequests).toEqual([]);
    },
  );

  it("P8: with a valid body, keys elsewhere are ignored and DCM receives the body's key", async () => {
    const p = await start();
    const res = await raw(p, {
      path: `${REGISTER}?apiKey=query-key&api-key=query-key`,
      headers: {
        ...json,
        "api-key": "header-key",
        authorization: "Bearer auth-key",
        cookie: "apiKey=cookie-key",
      },
      body: JSON.stringify({ apiKey: KEY }),
    });
    expect(res.status).toBe(201);
    expect(p.dcmRequests).toEqual([
      { method: "GET", path: "/api/v1/me", apiKey: KEY },
    ]);
  });
});

describe("P11: methods", () => {
  for (const path of PATHS) {
    it.each(["GET", "PUT", "DELETE", "PATCH", "OPTIONS"])(
      `P11: %s ${path} → 405 with Allow: POST and no Access-Control-* header`,
      async (method) => {
        const p = await start();
        const res = await raw(p, {
          method,
          path,
          headers: {
            ...json,
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type",
          },
          body: JSON.stringify({ apiKey: KEY }),
        });
        expect(res.status).toBe(405);
        expect(res.headers.allow).toBe("POST");
        expect(res.json).toStrictEqual({
          error: { code: "method_not_allowed", message: "Use POST." },
        });
        expect(
          Object.keys(res.headers).filter((h) =>
            h.startsWith("access-control-"),
          ),
        ).toEqual([]);
        expect(p.dcmRequests).toEqual([]);
      },
    );
  }

  it("P11: unknown paths, a trailing slash and a different case get 404 not_found", async () => {
    const p = await start();
    const spy = vi.spyOn(p.vault, "upsertKey");
    for (const path of [
      "/api/v1/registration/",
      "/api/v1/Registration",
      "/API/v1/registration",
      "/Api/v1/registration/status",
      "/api/v1/registration/other",
      "/api/v2/registration",
    ]) {
      const res = await raw(p, {
        path,
        headers: json,
        body: JSON.stringify({ apiKey: KEY }),
      });
      expect(res.status).toBe(404);
      expect(codeOf(res)).toBe("not_found");
    }
    expect(spy).not.toHaveBeenCalled();
    expect(p.dcmRequests).toEqual([]);
  });
});
