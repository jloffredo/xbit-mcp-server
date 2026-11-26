import { describe, expect, it } from "vitest";
import { PortalError } from "../../src/portal-api/errors.js";
import { verifyKey } from "../../src/portal-api/verify-key.js";

const BASE = "https://dcm.test";
const KEY = "canary-key-7f3a9c";

type Responder = (signal: AbortSignal | undefined) => Promise<Response>;

function stub(responder: Responder) {
  const calls: { method: string; url: string; apiKey: string | null }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(input),
      apiKey: new Headers(init?.headers).get("api-key"),
    });
    return responder(init?.signal ?? undefined);
  };
  return {
    calls,
    dcm: { baseUrl: BASE, timeoutMs: 50, fetch },
  };
}

const json =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
const text =
  (body: string, status = 200) =>
  async () =>
    new Response(body, { status });

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(PortalError);
    const e = err as PortalError;
    for (const s of [e.message, e.stack ?? "", String(e)]) {
      expect(s).not.toContain(KEY);
    }
    return e.code;
  }
  throw new Error("expected verifyKey to reject");
}

const USER = {
  id: 5,
  username: "ana@example.org",
  email: "ana@example.org",
  first_name: "Ana",
  role_id: 2,
  active: true,
};

describe("P6: verifyKey", () => {
  it("P6: sends exactly one GET /api/v1/me with the key as api-key", async () => {
    const s = stub(json(USER));
    await verifyKey(s.dcm, KEY);
    expect(s.calls).toEqual([
      { method: "GET", url: `${BASE}/api/v1/me`, apiKey: KEY },
    ]);
  });

  it("P6: parses a top-level UserResponse and drops every other field", async () => {
    const s = stub(json(USER));
    expect(await verifyKey(s.dcm, KEY)).toStrictEqual({
      dcmUserId: 5,
      username: "ana@example.org",
    });
  });

  it("P6: parses a { data: UserResponse } envelope", async () => {
    const s = stub(json({ success: true, data: USER }));
    expect(await verifyKey(s.dcm, KEY)).toStrictEqual({
      dcmUserId: 5,
      username: "ana@example.org",
    });
  });

  it("P6: accepts a user whose active field is missing", async () => {
    const { active: _active, ...noActive } = USER;
    const s = stub(json(noActive));
    expect((await verifyKey(s.dcm, KEY)).dcmUserId).toBe(5);
  });

  it("P6: active false → account_inactive", async () => {
    const s = stub(json({ ...USER, active: false }));
    expect(await codeOf(verifyKey(s.dcm, KEY))).toBe("account_inactive");
  });

  it.each([
    ["string id", json({ ...USER, id: "5" })],
    ["id 0", json({ ...USER, id: 0 })],
    ["negative id", json({ ...USER, id: -1 })],
    ["fractional id", json({ ...USER, id: 1.5 })],
    ["missing username", json({ id: 5 })],
    ["empty username", json({ ...USER, username: "" })],
    ["non-boolean active", json({ ...USER, active: "no" })],
    ["a non-object", json([USER])],
    ["data that isn't a user", json({ data: { id: "x" } })],
    ["non-JSON", text("<html>ok</html>")],
    ["an empty body", text("")],
  ])("P6: %s → dcm_unavailable", async (_name, responder) => {
    const s = stub(responder);
    expect(await codeOf(verifyKey(s.dcm, KEY))).toBe("dcm_unavailable");
  });

  it.each([401, 403])("P6: DCM %i → key_rejected", async (status) => {
    const s = stub(json({ message: `bad key ${KEY}` }, status));
    expect(await codeOf(verifyKey(s.dcm, KEY))).toBe("key_rejected");
  });

  it.each([404, 500, 302])("P6: DCM %i → dcm_unavailable", async (status) => {
    const s = stub(json({ message: `echo ${KEY}` }, status));
    expect(await codeOf(verifyKey(s.dcm, KEY))).toBe("dcm_unavailable");
  });

  it("P6: a network error → dcm_unavailable", async () => {
    const s = stub(async () => {
      throw new TypeError(`fetch failed for ${KEY}`);
    });
    expect(await codeOf(verifyKey(s.dcm, KEY))).toBe("dcm_unavailable");
  });

  it("P6: a hang past timeoutMs → dcm_unavailable", async () => {
    const s = stub(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    expect(await codeOf(verifyKey(s.dcm, KEY))).toBe("dcm_unavailable");
  });
});
