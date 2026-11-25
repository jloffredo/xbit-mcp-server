import type { RequestListener } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpApp } from "../../src/http/app.js";
import { HTTP_DEFAULTS } from "../../src/http/config.js";
import { serve, type RunningServer } from "../../src/http/serve.js";
import {
  createMemoryVault,
  DCM_BASE_URL,
  jsonResponse,
  register,
} from "./helpers.js";

/** A DCM fetch that hangs until release() is called. */
function gatedDcm() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let entered!: () => void;
  const reached = new Promise<void>((resolve) => (entered = resolve));
  const fetch: typeof globalThis.fetch = async () => {
    entered();
    await gate;
    return jsonResponse({ id: 1 });
  };
  return { fetch, release, reached };
}

let running: RunningServer | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

async function start(
  fetch: typeof globalThis.fetch,
  shutdownTimeoutMs?: number,
) {
  const vault = createMemoryVault();
  const close = vi.spyOn(vault, "close");
  const logs: string[] = [];
  let app: RequestListener = () => {};
  running = await serve({
    app: (req, res) => app(req, res),
    vault,
    host: "127.0.0.1",
    port: 0,
    log: (line) => logs.push(line),
    ...(shutdownTimeoutMs !== undefined && { shutdownTimeoutMs }),
  });
  const url = `http://127.0.0.1:${running.port}`;
  app = createHttpApp({
    vault,
    dcm: { baseUrl: DCM_BASE_URL, timeoutMs: 30_000, fetch },
    config: { ...HTTP_DEFAULTS, publicBaseUrl: url },
    log: (line) => logs.push(line),
  });
  const token = await register(vault, 1, "k");
  const callWhoami = () =>
    fetch_(`${url}/mcp/${token}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "xbit_whoami", arguments: {} },
      }),
    });
  return { url, close, logs, callWhoami, running };
}
const fetch_ = globalThis.fetch;

describe("H17: graceful shutdown", () => {
  it("logs listening with host and port only", async () => {
    const { logs, running: r } = await start(gatedDcm().fetch);
    expect(JSON.parse(logs[0]!)).toEqual({
      time: expect.any(String),
      level: "info",
      event: "listening",
      host: "127.0.0.1",
      port: r.port,
    });
  });

  it("waits for an in-flight request, refuses new connections, then closes the vault", async () => {
    const dcm = gatedDcm();
    const { url, close, logs, callWhoami, running: r } = await start(dcm.fetch);

    const inFlight = callWhoami();
    await dcm.reached;
    const stopped = r.stop();

    await expect(fetch_(`${url}/healthz`)).rejects.toThrow();
    expect(close).not.toHaveBeenCalled();

    dcm.release();
    const res = await inFlight;
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('\\"id\\": 1');

    await stopped;
    expect(close).toHaveBeenCalledOnce();
    expect(
      logs
        .map((l) => (JSON.parse(l) as { event?: string }).event)
        .filter(Boolean),
    ).toEqual(["listening", "stopping", "stopped"]);
  });

  it("destroys connections still open after the timeout, then closes the vault", async () => {
    const dcm = gatedDcm();
    const { close, callWhoami, running: r } = await start(dcm.fetch, 100);

    const inFlight = callWhoami().then(
      () => "answered",
      () => "dropped",
    );
    await dcm.reached;
    const started = performance.now();
    await r.stop();

    expect(performance.now() - started).toBeLessThan(2000);
    expect(await inFlight).toBe("dropped");
    expect(close).toHaveBeenCalledOnce();
    dcm.release();
  });

  it("stop() is idempotent", async () => {
    const { close, running: r } = await start(gatedDcm().fetch);
    await Promise.all([r.stop(), r.stop()]);
    await r.stop();
    expect(close).toHaveBeenCalledOnce();
  });

  it("rejects when the port is taken", async () => {
    const { running: r } = await start(gatedDcm().fetch);
    await expect(
      serve({
        app: () => {},
        vault: { close: async () => {} },
        host: "127.0.0.1",
        port: r.port,
        log: () => {},
      }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
  });
});
