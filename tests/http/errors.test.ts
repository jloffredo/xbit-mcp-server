import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VaultIntegrityError,
  VaultUnavailableError,
} from "../../src/vault/index.js";
import { createMemoryVault, register, startApp } from "./helpers.js";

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

const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

const NOT_FOUND =
  '{"jsonrpc":"2.0","error":{"code":-32001,"message":"Not found"},"id":null}';

let app: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

async function start(...args: Parameters<typeof startApp>) {
  app = await startApp(...args);
  return app;
}

function post(url: string, path: string, init: RequestInit = {}) {
  return fetch(`${url}${path}`, {
    method: "POST",
    body: INITIALIZE,
    ...init,
    headers: { ...MCP_HEADERS, ...init.headers },
  });
}

/** Status, body and headers, minus the ones that legitimately vary. */
async function snapshot(res: Response) {
  const headers = Object.fromEntries(
    [...res.headers].filter(
      ([name]) => !["date", "keep-alive", "connection"].includes(name),
    ),
  );
  return { status: res.status, headers, body: await res.text() };
}

describe("H3: one 404 for every token that isn't live", () => {
  it("malformed, unknown, revoked and expired tokens get identical responses", async () => {
    let now = new Date("2026-01-01T00:00:00Z");
    const vault = createMemoryVault(() => now);
    const { url } = await start({ vault });

    const revoked = await register(vault, 1, "k1");
    await vault.revoke(1);
    const expired = await register(vault, 2, "k2");
    now = new Date("2026-12-01T00:00:00Z"); // > 180 days later

    const cases = {
      malformed: "not-a-token",
      unknown: `xbv1_${"A".repeat(43)}`,
      revoked,
      expired,
    };
    const results = await Promise.all(
      Object.values(cases).map(async (token) =>
        snapshot(await post(url, `/mcp/${token}`)),
      ),
    );

    expect(results[0]).toMatchObject({ status: 404, body: NOT_FOUND });
    expect(results[0]?.headers["content-type"]).toMatch(/^application\/json/);
    for (const result of results) expect(result).toEqual(results[0]);
  });
});

describe("H6: only POST is allowed on /mcp/:token", () => {
  it.each(["GET", "DELETE", "PUT", "PATCH"])(
    "%s gets 405 with Allow: POST and never reaches the vault",
    async (method) => {
      const { url, vault } = await start();
      const token = await register(vault, 1, "k");
      const resolve = vi.spyOn(vault, "resolve");

      const res = await fetch(`${url}/mcp/${token}`, {
        method,
        headers: MCP_HEADERS,
        ...(method !== "GET" && { body: INITIALIZE }),
      });

      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
      expect(await res.text()).toBe(
        '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Method not allowed"},"id":null}',
      );
      expect(resolve).not.toHaveBeenCalled();
    },
  );
});

describe("H9: vault failures", () => {
  it("VaultUnavailableError gets 503 with Retry-After: 5 and a fixed body", async () => {
    const lines: string[] = [];
    const { url, vault } = await start({ log: (line) => lines.push(line) });
    vi.spyOn(vault, "resolve").mockRejectedValue(
      new VaultUnavailableError({
        cause: new Error("ECONNREFUSED 10.0.0.5:3306"),
      }),
    );

    const res = await post(url, `/mcp/${`xbv1_${"B".repeat(43)}`}`);

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    const body = await res.text();
    expect(body).toBe(
      '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Service unavailable"},"id":null}',
    );
    expect(lines.join("\n")).not.toContain("ECONNREFUSED");
  });

  it("VaultIntegrityError gets 500 with a fixed body and logs one integrity event", async () => {
    const lines: string[] = [];
    const { url, vault } = await start({ log: (line) => lines.push(line) });
    vi.spyOn(vault, "resolve").mockRejectedValue(new VaultIntegrityError());

    const res = await post(url, `/mcp/${`xbv1_${"C".repeat(43)}`}`);

    expect(res.status).toBe(500);
    expect(res.headers.get("retry-after")).toBeNull();
    expect(await res.text()).toBe(
      '{"jsonrpc":"2.0","error":{"code":-32603,"message":"Internal error"},"id":null}',
    );
    const events = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events.filter((e) => e.event === "vault_integrity_failure")).toEqual(
      [
        expect.objectContaining({
          level: "error",
          event: "vault_integrity_failure",
        }),
      ],
    );
  });

  it("any other error gets the same fixed 500 and never its message", async () => {
    const { url, vault } = await start({ log: () => {} });
    vi.spyOn(vault, "resolve").mockRejectedValue(new Error("SECRET-DETAIL"));

    const res = await post(url, `/mcp/${`xbv1_${"D".repeat(43)}`}`);

    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).not.toContain("SECRET-DETAIL");
    expect(body).toContain("Internal error");
  });
});

describe("H19: the token is read from the path only", () => {
  it("POST /mcp and POST /mcp/ get H3's 404 without calling the vault", async () => {
    const { url, vault } = await start();
    const resolve = vi.spyOn(vault, "resolve");

    for (const path of ["/mcp", "/mcp/"]) {
      const res = await post(url, path);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("extra segments after a valid token get H3's 404 without calling the vault", async () => {
    const { url, vault } = await start();
    const token = await register(vault, 1, "k");
    const resolve = vi.spyOn(vault, "resolve");

    for (const path of [`/mcp/${token}/x`, `/mcp/${token}/x/y`]) {
      const res = await post(url, path);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("a valid token in Authorization, the query or a cookie is ignored", async () => {
    const { url, vault } = await start();
    const token = await register(vault, 1, "k");
    const resolve = vi.spyOn(vault, "resolve");
    const bad = `xbv1_${"Z".repeat(43)}`;

    const attempts = [
      post(url, "/mcp", { headers: { authorization: `Bearer ${token}` } }),
      post(url, `/mcp/${bad}`, {
        headers: { authorization: `Bearer ${token}` },
      }),
      post(url, `/mcp?token=${token}`),
      post(url, `/mcp/${bad}?token=${token}`),
      post(url, `/mcp/${bad}`, { headers: { cookie: `token=${token}` } }),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
    }
    // Only the path segment ever reaches the vault.
    expect(resolve.mock.calls).toEqual([[bad], [bad], [bad]]);
  });
});

describe("unmatched paths", () => {
  it("get a fixed JSON 404 that never echoes the path", async () => {
    const { url } = await start();
    const res = await fetch(`${url}/mpc/xbv1_typo-secret-ish`);
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).toBe(NOT_FOUND);
    expect(body).not.toContain("typo");
  });
});
