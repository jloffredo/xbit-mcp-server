import { afterEach, describe, expect, it, vi } from "vitest";
import { connectClient, jsonResponse } from "../http/helpers.js";
import { ME_USER, startPortal } from "./helpers.js";

const KEY_A = "dcm-key-A-1f2e3d";
const KEY_B = "dcm-key-B-9c8b7a";
const REGISTER = "/api/v1/registration";

let portal: Awaited<ReturnType<typeof startPortal>> | undefined;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
});

async function start() {
  portal = await startPortal();
  return portal;
}

function tokenOf(mcpUrl: string, base: string): string {
  expect(mcpUrl.startsWith(`${base}/mcp/`)).toBe(true);
  return mcpUrl.slice(`${base}/mcp/`.length);
}

describe("P1: register", () => {
  it("P1: a new user gets 201 and an mcpUrl that a real MCP client can use", async () => {
    const p = await start();
    const res = await p.post(REGISTER, { apiKey: KEY_A });

    expect(res.status).toBe(201);
    const body = res.body as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(
      ["dcmUserId", "mcpUrl", "status", "username"].sort(),
    );
    expect(body).toMatchObject({
      status: "created",
      dcmUserId: ME_USER.id,
      username: ME_USER.username,
    });
    expect(p.dcmRequests).toEqual([
      { method: "GET", path: "/api/v1/me", apiKey: KEY_A },
    ]);

    const token = tokenOf(body.mcpUrl!, p.url);
    const mcp = await connectClient(p.url, token);
    try {
      const { tools } = await mcp.client.listTools();
      expect(tools).toHaveLength(25);
      const result = await mcp.call("xbit_whoami");
      expect(result.isError).toBe(false);
      expect(p.dcmRequests.at(-1)).toEqual({
        method: "GET",
        path: "/api/v1/me",
        apiKey: KEY_A,
      });
    } finally {
      await mcp.close();
    }
  });
});

describe("P2: replace", () => {
  it("P2: a second key for the same user gets 200 updated, and the same URL now uses it", async () => {
    const p = await start();
    const first = await p.post(REGISTER, { apiKey: KEY_A });
    const token = tokenOf((first.body as { mcpUrl: string }).mcpUrl, p.url);

    const second = await p.post(REGISTER, { apiKey: KEY_B });
    expect(second.status).toBe(200);
    expect(second.body).toStrictEqual({
      status: "updated",
      dcmUserId: ME_USER.id,
      username: ME_USER.username,
    });

    const mcp = await connectClient(p.url, token);
    try {
      await mcp.call("xbit_whoami");
      expect(p.dcmRequests.at(-1)?.apiKey).toBe(KEY_B);
    } finally {
      await mcp.close();
    }
  });
});

describe("P6 through the router", () => {
  it("P6: DCM 401 gives 401 key_rejected and the vault is never called", async () => {
    const p = await start();
    p.setMe(() => jsonResponse({ message: "nope" }, 401));
    const upsert = vi.spyOn(p.vault, "upsertKey");

    const res = await p.post(REGISTER, { apiKey: KEY_A });
    expect(res.status).toBe(401);
    expect(res.body).toStrictEqual({
      error: {
        code: "key_rejected",
        message:
          "DCM did not accept this API key. Check that you copied your current key.",
      },
    });
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("P10: router 404", () => {
  it("P10: an unknown /api path gets the portal 404, not the JSON-RPC one", async () => {
    const p = await start();
    const res = await p.post("/api/v1/nope", { apiKey: KEY_A });
    expect(res.status).toBe(404);
    expect(res.body).toStrictEqual({
      error: { code: "not_found", message: "Not found." },
    });
    expect(p.dcmRequests).toEqual([]);
  });
});

describe("P15: concurrency", () => {
  it("P15: 10 parallel registrations for one new user give one created and nine updated", async () => {
    const p = await start();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        p.post(REGISTER, { apiKey: `${KEY_A}-${i}` }),
      ),
    );

    const created = results.filter((r) => r.status === 201);
    const updated = results.filter((r) => r.status === 200);
    expect(created).toHaveLength(1);
    expect(updated).toHaveLength(9);
    expect((created[0]!.body as { status: string }).status).toBe("created");
    expect(typeof (created[0]!.body as { mcpUrl?: unknown }).mcpUrl).toBe(
      "string",
    );
    for (const r of updated) {
      expect(r.body).toStrictEqual({
        status: "updated",
        dcmUserId: ME_USER.id,
        username: ME_USER.username,
      });
    }
    expect(await p.vault.status(ME_USER.id)).not.toBeNull();
  });
});
