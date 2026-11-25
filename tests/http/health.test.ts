import { afterEach, describe, expect, it, vi } from "vitest";
import { VaultUnavailableError } from "../../src/vault/index.js";
import { rawRequest, register, startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

const get = (path: string, host = "10.0.0.7:3000") =>
  rawRequest(app!.url, { method: "GET", path, headers: { host } });

describe("H15: /healthz", () => {
  it("returns 200 ok without touching the vault or DCM", async () => {
    app = await startApp();
    const resolve = vi.spyOn(app.vault, "resolve");
    const ping = vi.spyOn(app.vault, "ping");

    const res = await get("/healthz");

    expect(res.status).toBe(200);
    expect(res.body).toBe('{"status":"ok"}');
    expect(resolve).not.toHaveBeenCalled();
    expect(ping).not.toHaveBeenCalled();
    expect(app.dcmRequests).toEqual([]);
  });
});

describe("H15: /readyz", () => {
  it("returns 200 ready when the vault answers", async () => {
    app = await startApp();
    const ping = vi.spyOn(app.vault, "ping");
    const res = await get("/readyz");
    expect(res.status).toBe(200);
    expect(res.body).toBe('{"status":"ready"}');
    expect(ping).toHaveBeenCalledOnce();
    expect(app.dcmRequests).toEqual([]);
  });

  it("returns 503 unavailable when ping throws, with no detail", async () => {
    app = await startApp();
    vi.spyOn(app.vault, "ping").mockRejectedValue(
      new VaultUnavailableError({ cause: new Error("ECONNREFUSED 10.1.2.3") }),
    );
    const res = await get("/readyz");
    expect(res.status).toBe(503);
    expect(res.body).toBe('{"status":"unavailable"}');
    expect(app.logs.join("\n")).not.toContain("ECONNREFUSED");
  });

  it("returns 503 when ping takes longer than the timeout", async () => {
    app = await startApp({ readyTimeoutMs: 50 });
    vi.spyOn(app.vault, "ping").mockReturnValue(new Promise(() => {}));
    const started = performance.now();
    const res = await get("/readyz");
    expect(res.status).toBe(503);
    expect(res.body).toBe('{"status":"unavailable"}');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("defaults the timeout to 2 s", async () => {
    app = await startApp();
    vi.spyOn(app.vault, "ping").mockReturnValue(new Promise(() => {}));
    const started = performance.now();
    expect((await get("/readyz")).status).toBe(503);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(1900);
    expect(elapsed).toBeLessThan(3000);
  });
});

describe("H15: health endpoints and the guards", () => {
  it("work with any Host (probes send Host: <ip>), but /mcp still checks it", async () => {
    app = await startApp();
    const token = await register(app.vault, 1, "k");
    for (const host of ["10.0.0.7:3000", "evil.example", "127.0.0.1"]) {
      expect((await get("/healthz", host)).status).toBe(200);
      expect((await get("/readyz", host)).status).toBe(200);
    }
    const mcp = await rawRequest(app.url, {
      path: `/mcp/${token}`,
      headers: { host: "10.0.0.7:3000", "content-type": "application/json" },
      body: "{}",
    });
    expect(mcp.status).toBe(403);
  });

  it("still get the H12 headers", async () => {
    app = await startApp();
    for (const path of ["/healthz", "/readyz"]) {
      const res = await get(path);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["x-powered-by"]).toBeUndefined();
    }
  });

  it("don't count toward the /mcp rate limits", async () => {
    app = await startApp({
      config: { notFoundLimitPerIp: 1, rateLimitPerToken: 1 },
    });
    for (let i = 0; i < 5; i++) {
      expect((await get("/healthz")).status).toBe(200);
      expect((await get("/readyz")).status).toBe(200);
    }
    const token = await register(app.vault, 1, "k");
    const res = await fetch(`${app.url}/mcp/${token}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(200);
  });

  it("are logged with their own route", async () => {
    app = await startApp();
    await get("/healthz");
    await get("/readyz");
    await expect.poll(() => app!.logs.length).toBe(2);
    expect(
      app.logs.map((l) => (JSON.parse(l) as { route: string }).route),
    ).toEqual(["/healthz", "/readyz"]);
  });
});
