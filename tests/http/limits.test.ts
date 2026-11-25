import { afterEach, describe, expect, it, vi } from "vitest";
import { register, startApp } from "./helpers.js";

const TOOLS_LIST = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/list",
  params: {},
});
const TOO_MANY =
  '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Too many requests"},"id":null}';
const UNKNOWN = `xbv1_${"U".repeat(43)}`;

let app: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

async function setup(
  config: {
    rateLimitPerToken?: number;
    notFoundLimitPerIp?: number;
    trustProxy?: boolean;
  } = {},
) {
  let t = 5_000_000;
  app = await startApp({ now: () => t, config });
  const { url } = app;
  const post = async (token: string, ip?: string) => {
    const res = await fetch(`${url}/mcp/${token}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(ip && { "x-forwarded-for": ip }),
      },
      body: TOOLS_LIST,
    });
    return {
      status: res.status,
      retryAfter: res.headers.get("retry-after"),
      body: await res.text(),
    };
  };
  return {
    vault: app.vault,
    post,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("H11: per-user rate limit", () => {
  it("request 121 in a minute gets 429; the next window is allowed again", async () => {
    const { vault, post, advance } = await setup();
    const token = await register(vault, 1, "k");

    for (let i = 1; i <= 120; i++)
      expect((await post(token)).status, `request ${i}`).toBe(200);
    advance(15_000);
    expect(await post(token)).toEqual({
      status: 429,
      retryAfter: "45",
      body: TOO_MANY,
    });

    advance(45_000);
    expect((await post(token)).status).toBe(200);
  });

  it("is keyed by user, so a reissued token shares the old token's count", async () => {
    const { vault, post } = await setup({ rateLimitPerToken: 2 });
    const first = await register(vault, 1, "k");
    await post(first);
    await post(first);
    const second = await vault.reissueToken(1);
    expect((await post(second!)).status).toBe(429);
  });

  it("does not affect other users", async () => {
    const { vault, post } = await setup({ rateLimitPerToken: 1 });
    const a = await register(vault, 1, "ka");
    const b = await register(vault, 2, "kb");
    await post(a);
    expect((await post(a)).status).toBe(429);
    expect((await post(b)).status).toBe(200);
  });
});

describe("H11: per-IP 404 limit", () => {
  it("after more than 20 404s, even a valid token from that IP gets 429 before the vault", async () => {
    const { vault, post } = await setup();
    const token = await register(vault, 1, "k");

    for (let i = 1; i <= 21; i++)
      expect((await post(UNKNOWN, "203.0.113.9")).status, `404 #${i}`).toBe(
        404,
      );

    const resolve = vi.spyOn(vault, "resolve");
    expect(await post(token, "203.0.113.9")).toEqual({
      status: 429,
      retryAfter: "60",
      body: TOO_MANY,
    });
    expect(await post(UNKNOWN, "203.0.113.9")).toMatchObject({ status: 429 });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("20 404s are still under the limit", async () => {
    const { vault, post } = await setup();
    const token = await register(vault, 1, "k");
    for (let i = 0; i < 20; i++) await post(UNKNOWN, "203.0.113.9");
    expect((await post(token, "203.0.113.9")).status).toBe(200);
  });

  it("other IPs are not affected, and the block ends with the window", async () => {
    const { vault, post, advance } = await setup({ notFoundLimitPerIp: 1 });
    const token = await register(vault, 1, "k");
    await post(UNKNOWN, "203.0.113.9");
    await post(UNKNOWN, "203.0.113.9");
    expect((await post(token, "203.0.113.9")).status).toBe(429);
    expect((await post(token, "198.51.100.7")).status).toBe(200);

    advance(60_000);
    expect((await post(token, "203.0.113.9")).status).toBe(200);
  });

  it("without trust proxy, a spoofed X-Forwarded-For doesn't dodge the limit", async () => {
    const { vault, post } = await setup({
      notFoundLimitPerIp: 1,
      trustProxy: false,
    });
    const token = await register(vault, 1, "k");
    await post(UNKNOWN, "203.0.113.1");
    await post(UNKNOWN, "203.0.113.2");
    expect((await post(token, "203.0.113.3")).status).toBe(429);
  });

  it("successful requests don't count toward the 404 limit", async () => {
    const { vault, post } = await setup({ notFoundLimitPerIp: 1 });
    const token = await register(vault, 1, "k");
    for (let i = 0; i < 5; i++)
      expect((await post(token, "203.0.113.9")).status).toBe(200);
  });
});
