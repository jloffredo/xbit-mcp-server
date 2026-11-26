import { afterEach, describe, expect, it } from "vitest";
import { jsonResponse } from "../http/helpers.js";
import { meResponse, startPortal, type StartPortalOptions } from "./helpers.js";

const GOOD = "dcm-key-good-111";
const BAD = "dcm-key-bad-999";
const REGISTER = "/api/v1/registration";
const STATUS = "/api/v1/registration/status";
const RATE_LIMITED = {
  error: {
    code: "rate_limited",
    message: "Too many requests. Try again later.",
  },
};

let portal: Awaited<ReturnType<typeof startPortal>> | undefined;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
});

/** DCM accepts GOOD, rejects BAD with 401, and anything else gets a 500. */
async function start(options: StartPortalOptions = {}) {
  portal = await startPortal(options);
  portal.setMe((req) =>
    req.apiKey === GOOD
      ? meResponse()
      : req.apiKey === BAD
        ? jsonResponse({ message: "no" }, 401)
        : jsonResponse({ message: "down" }, 500),
  );
  return portal;
}

const from = (ip: string) => ({ headers: { "x-forwarded-for": ip } });

describe("P9: requests per IP", () => {
  it("P9: the 11th request in a minute gets 429 with Retry-After; 404s and 405s count; the window resets", async () => {
    const p = await start();
    // 10 requests of mixed kinds: OK, 404 and 405 all count.
    for (let i = 0; i < 6; i++) {
      expect(
        (await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.1"))).status,
      ).toBe(200);
    }
    for (let i = 0; i < 2; i++) {
      expect(
        (await p.post("/api/v1/nope", { apiKey: GOOD }, from("10.0.0.1")))
          .status,
      ).toBe(404);
    }
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${p.url}${STATUS}`, {
        method: "GET",
        ...from("10.0.0.1"),
      });
      expect(res.status).toBe(405);
    }

    const dcmCalls = p.dcmRequests.length;
    const limited = await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.1"));
    expect(limited.status).toBe(429);
    expect(limited.body).toStrictEqual(RATE_LIMITED);
    expect(Number(limited.headers.get("retry-after"))).toBe(60);
    expect(p.dcmRequests.length).toBe(dcmCalls);

    p.advance(30_000);
    const later = await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.1"));
    expect(later.status).toBe(429);
    expect(Number(later.headers.get("retry-after"))).toBe(30);

    p.advance(30_000);
    expect(
      (await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.1"))).status,
    ).toBe(200);
  });

  it("P9: a second IP is unaffected", async () => {
    const p = await start({ limits: { perIp: 2 } });
    await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.1"));
    await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.1"));
    expect(
      (await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.1"))).status,
    ).toBe(429);
    expect(
      (await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.2"))).status,
    ).toBe(200);
  });

  it("P9: without trust proxy, a spoofed X-Forwarded-For doesn't dodge the limit", async () => {
    const p = await start({
      limits: { perIp: 2 },
      config: { trustProxy: false },
    });
    await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.1"));
    await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.2"));
    expect(
      (await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.3"))).status,
    ).toBe(429);
  });
});

describe("P9: rejected keys per IP", () => {
  it("P9: the 6th rejected key in 15 minutes gets 429, then even a valid key is blocked without calling DCM, until the window ends", async () => {
    const p = await start({ limits: { perIp: 1000 } });
    for (let i = 0; i < 5; i++) {
      const res = await p.post(REGISTER, { apiKey: BAD }, from("10.0.0.9"));
      expect(res.status).toBe(401);
    }

    const sixth = await p.post(REGISTER, { apiKey: BAD }, from("10.0.0.9"));
    expect(sixth.status).toBe(429);
    expect(sixth.body).toStrictEqual(RATE_LIMITED);
    expect(Number(sixth.headers.get("retry-after"))).toBe(15 * 60);

    const dcmCalls = p.dcmRequests.length;
    const valid = await p.post(REGISTER, { apiKey: GOOD }, from("10.0.0.9"));
    expect(valid.status).toBe(429);
    expect(Number(valid.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(p.dcmRequests.length).toBe(dcmCalls);

    // Other IPs are unaffected.
    expect(
      (await p.post(REGISTER, { apiKey: GOOD }, from("10.0.0.10"))).status,
    ).toBe(201);

    p.advance(15 * 60_000);
    expect(
      (await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.9"))).status,
    ).toBe(200);
  });

  it("P9: valid keys and DCM failures never count as rejected", async () => {
    const p = await start({ limits: { perIp: 1000, keyRejectPerIp: 1 } });
    for (let i = 0; i < 3; i++) {
      expect(
        (await p.post(STATUS, { apiKey: GOOD }, from("10.0.0.5"))).status,
      ).toBe(200);
      expect(
        (await p.post(STATUS, { apiKey: "dcm-key-502" }, from("10.0.0.5")))
          .status,
      ).toBe(502);
    }
    // One rejection is still allowed (limit 1); the second is the one over it.
    expect(
      (await p.post(STATUS, { apiKey: BAD }, from("10.0.0.5"))).status,
    ).toBe(401);
    expect(
      (await p.post(STATUS, { apiKey: BAD }, from("10.0.0.5"))).status,
    ).toBe(429);
  });
});
