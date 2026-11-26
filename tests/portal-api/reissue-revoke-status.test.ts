import { afterEach, describe, expect, it, vi } from "vitest";
import { connectClient, jsonResponse } from "../http/helpers.js";
import { ME_USER, startPortal } from "./helpers.js";

const KEY = "dcm-key-R-4d5e6f";
const REGISTER = "/api/v1/registration";
const STATUS = "/api/v1/registration/status";
const REISSUE = "/api/v1/registration/reissue";
const REVOKE = "/api/v1/registration/revoke";

/** The transport's exact H3 404. */
const MCP_NOT_FOUND =
  '{"jsonrpc":"2.0","error":{"code":-32001,"message":"Not found"},"id":null}';
const NOT_REGISTERED = {
  error: {
    code: "not_registered",
    message: "There is no registration for this DCM user.",
  },
};
const USER = { dcmUserId: ME_USER.id, username: ME_USER.username };
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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

function tokenOf(p: Portal, mcpUrl: string): string {
  expect(mcpUrl.startsWith(`${p.url}/mcp/`)).toBe(true);
  return mcpUrl.slice(`${p.url}/mcp/`.length);
}

async function registered(p: Portal): Promise<string> {
  const res = await p.post(REGISTER, { apiKey: KEY });
  expect(res.status).toBe(201);
  return tokenOf(p, (res.body as { mcpUrl: string }).mcpUrl);
}

/** One MCP initialize on /mcp/<token>, raw, so a 404 body can be compared. */
async function mcpPost(p: Portal, token: string) {
  const res = await fetch(`${p.url}/mcp/${token}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    }),
  });
  return { status: res.status, body: await res.text() };
}

describe("P3: reissue", () => {
  it("P3: gives a new mcpUrl; the old URL gets the H3 404 and the new one works with the stored key", async () => {
    const p = await start();
    const oldToken = await registered(p);

    const res = await p.post(REISSUE, { apiKey: KEY });
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ["dcmUserId", "mcpUrl", "status", "username"].sort(),
    );
    expect(body).toMatchObject({ status: "reissued", ...USER });
    const newToken = tokenOf(p, body.mcpUrl as string);
    expect(newToken).not.toBe(oldToken);

    expect(await mcpPost(p, oldToken)).toEqual({
      status: 404,
      body: MCP_NOT_FOUND,
    });

    const mcp = await connectClient(p.url, newToken);
    try {
      await mcp.call("xbit_whoami");
      expect(p.dcmRequests.at(-1)?.apiKey).toBe(KEY);
    } finally {
      await mcp.close();
    }
  });

  it("P3: with no entry, gives 404 not_registered", async () => {
    const p = await start();
    const res = await p.post(REISSUE, { apiKey: KEY });
    expect(res.status).toBe(404);
    expect(res.body).toStrictEqual(NOT_REGISTERED);
  });
});

describe("P4: revoke", () => {
  it("P4: gives 200 revoked, the URL gets 404 afterwards, and a second revoke gets not_registered", async () => {
    const p = await start();
    const token = await registered(p);

    const res = await p.post(REVOKE, { apiKey: KEY });
    expect(res.status).toBe(200);
    expect(res.body).toStrictEqual({ status: "revoked", ...USER });

    expect(await mcpPost(p, token)).toEqual({
      status: 404,
      body: MCP_NOT_FOUND,
    });

    const again = await p.post(REVOKE, { apiKey: KEY });
    expect(again.status).toBe(404);
    expect(again.body).toStrictEqual(NOT_REGISTERED);
  });
});

describe("P5: status", () => {
  it("P5: an unregistered user gets 200 registered: false", async () => {
    const p = await start();
    const res = await p.post(STATUS, { apiKey: KEY });
    expect(res.status).toBe(200);
    expect(res.body).toStrictEqual({ registered: false, ...USER });
  });

  it("P5: a registered user gets the five ISO timestamps, lastUsedAt null until the URL is used, and never the key or token", async () => {
    const p = await start();
    const token = await registered(p);

    const before = await p.post(STATUS, { apiKey: KEY });
    expect(before.status).toBe(200);
    const b = before.body as Record<string, unknown>;
    expect(Object.keys(b).sort()).toEqual(
      [
        "createdAt",
        "dcmUserId",
        "expiresAt",
        "keyUpdatedAt",
        "lastUsedAt",
        "registered",
        "tokenIssuedAt",
        "username",
      ].sort(),
    );
    expect(b).toMatchObject({ registered: true, ...USER, lastUsedAt: null });
    for (const field of [
      "createdAt",
      "keyUpdatedAt",
      "tokenIssuedAt",
      "expiresAt",
    ]) {
      expect(b[field]).toMatch(ISO);
    }

    const mcp = await connectClient(p.url, token);
    await mcp.close();

    const after = await p.post(STATUS, { apiKey: KEY });
    expect((after.body as Record<string, unknown>).lastUsedAt).toMatch(ISO);

    for (const res of [before, after]) {
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(token);
    }
  });
});

describe("P6: every endpoint checks the key before the vault", () => {
  it.each([REGISTER, STATUS, REISSUE, REVOKE])(
    "P6: %s with a rejected key gets 401 and makes no vault call",
    async (path) => {
      const p = await start();
      p.setMe(() => jsonResponse({ message: "nope" }, 401));
      const spies = (
        ["upsertKey", "status", "reissueToken", "revoke"] as const
      ).map((m) => vi.spyOn(p.vault, m));

      const res = await p.post(path, { apiKey: KEY });
      expect(res.status).toBe(401);
      expect((res.body as { error: { code: string } }).error.code).toBe(
        "key_rejected",
      );
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    },
  );
});
