import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Router } from "express";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { PORTAL_UI_CSP } from "../../src/http/static-ui.js";
import { rawRequest, register, startApp } from "./helpers.js";

const INDEX = "<!doctype html><title>portal</title>";
const NOT_FOUND =
  '{"jsonrpc":"2.0","error":{"code":-32001,"message":"Not found"},"id":null}';

const uiDir = mkdtempSync(join(tmpdir(), "portal-ui-test-"));
writeFileSync(join(uiDir, "index.html"), INDEX);
mkdirSync(join(uiDir, "assets"));
writeFileSync(join(uiDir, "assets", "a.js"), "console.log(1)");
writeFileSync(join(uiDir, ".env"), "SECRET=1");
mkdirSync(join(uiDir, "mcp"));
writeFileSync(join(uiDir, "mcp", "x"), "should never be served");
mkdirSync(join(uiDir, "api"));
writeFileSync(join(uiDir, "api", "x"), "should never be served");
afterAll(() => rmSync(uiDir, { recursive: true, force: true }));

let app: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function get(path: string, headers: Record<string, string> = {}) {
  const host = new URL(app!.url).host;
  return rawRequest(app!.url, {
    method: "GET",
    path,
    headers: { host, ...headers },
  });
}
const html = { accept: "text/html,application/xhtml+xml" };

describe("H16: /api mount", () => {
  it("mounts apiRouter at /api, behind the Host guard and with H12 headers", async () => {
    const apiRouter = Router();
    apiRouter.get("/ping", (_req, res) => {
      res.json({ pong: true });
    });
    app = await startApp({ apiRouter });

    const res = await get("/api/ping");
    expect(res.status).toBe(200);
    expect(res.body).toBe('{"pong":true}');
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((await get("/api/ping", { host: "evil.example" })).status).toBe(403);
  });

  it("an unknown /api path under a router still gets the fixed 404", async () => {
    app = await startApp({ apiRouter: Router() });
    expect(await get("/api/nope")).toMatchObject({
      status: 404,
      body: NOT_FOUND,
    });
  });

  it("without apiRouter, /api/* gets the fixed JSON 404", async () => {
    app = await startApp();
    for (const path of ["/api", "/api/x", "/api/x/y"]) {
      expect(await get(path)).toMatchObject({ status: 404, body: NOT_FOUND });
    }
  });

  it("an /api route can't take over /mcp", async () => {
    const apiRouter = Router();
    apiRouter.use((_req, res) => {
      res.send("api caught it");
    });
    app = await startApp({ apiRouter });
    const res = await get("/mcp/abc/def");
    expect(res.body).toBe(NOT_FOUND);
  });
});

describe("H16: static portal UI", () => {
  it("serves index.html at / and for HTML navigations (SPA fallback)", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    for (const path of ["/", "/some/route", "/register?x=1"]) {
      const res = await get(path, html);
      expect(res.status, path).toBe(200);
      expect(res.body, path).toBe(INDEX);
      expect(res.headers["content-type"], path).toMatch(/^text\/html/);
    }
  });

  it("serves files, keeping H12's no-store", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    const res = await get("/assets/a.js");
    expect(res.status).toBe(200);
    expect(res.body).toBe("console.log(1)");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((await get("/", html)).headers["cache-control"]).toBe("no-store");
  });

  it("never serves dotfiles", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    for (const headers of [{}, html]) {
      const res = await get("/.env", headers);
      expect(res.body).not.toContain("SECRET");
    }
    expect((await get("/.env")).status).toBe(404);
  });

  it("never serves UI files or index.html for /mcp, /api, /healthz or /readyz", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    const token = await register(app.vault, 1, "k");
    const cases: Array<[string, number]> = [
      ["/mcp", 404],
      ["/mcp/x", 405], // matches /mcp/:token, so GET is 405
      ["/mcp/x/y", 404],
      [`/mcp/${token}`, 405],
      ["/api/x", 404],
      ["/healthz", 200],
      ["/readyz", 200],
    ];
    for (const [path, status] of cases) {
      const res = await get(path, html);
      expect(res.status, path).toBe(status);
      expect(res.body, path).not.toContain("portal");
      expect(res.body, path).not.toContain("should never be served");
    }
  });

  it("doesn't use the SPA fallback for non-HTML requests or non-GET methods", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    expect(
      await get("/some/route", { accept: "application/json" }),
    ).toMatchObject({ status: 404, body: NOT_FOUND });
    const host = new URL(app.url).host;
    const post = await rawRequest(app.url, {
      method: "POST",
      path: "/some/route",
      headers: { host, ...html },
    });
    expect(post).toMatchObject({ status: 404, body: NOT_FOUND });
  });

  it("without portalUiDir, / gets the fixed 404", async () => {
    app = await startApp();
    expect(await get("/", html)).toMatchObject({
      status: 404,
      body: NOT_FOUND,
    });
  });

  it("does not redirect a directory path", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    const res = await get("/assets");
    expect(res.status).not.toBe(301);
    expect(res.headers.location).toBeUndefined();
  });
});

// SPEC-portal-ui.md U12, word for word.
const U12_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

describe("U12: CSP on UI responses only", () => {
  it("PORTAL_UI_CSP is the spec's header value", () => {
    expect(PORTAL_UI_CSP).toBe(U12_CSP);
  });

  it("files, / and the SPA fallback carry exactly the CSP, plus H12's headers", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    const cases: Array<[string, Record<string, string>]> = [
      ["/", html],
      ["/assets/a.js", {}],
      ["/some/route", html],
    ];
    for (const [path, headers] of cases) {
      const res = await get(path, headers);
      expect(res.status, path).toBe(200);
      expect(res.headers["content-security-policy"], path).toBe(U12_CSP);
      expect(res.headers["cache-control"], path).toBe("no-store");
      expect(res.headers["referrer-policy"], path).toBe("no-referrer");
      expect(res.headers["x-content-type-options"], path).toBe("nosniff");
      expect(res.headers["x-powered-by"], path).toBeUndefined();
    }
  });

  it("reserved paths, health checks, dotfiles and other 404s carry no CSP", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    const cases: Array<[string, Record<string, string>]> = [
      ["/mcp/x", html],
      ["/api/x", html],
      ["/healthz", {}],
      ["/readyz", {}],
      ["/.env", {}],
      ["/.env", html],
      ["/missing.js", { accept: "application/javascript" }],
      ["/some/route", { accept: "application/json" }],
    ];
    for (const [path, headers] of cases) {
      const res = await get(path, headers);
      expect(
        res.headers["content-security-policy"],
        `${path} ${JSON.stringify(headers)}`,
      ).toBeUndefined();
    }
  });

  it("without PORTAL_UI_DIR, no response carries it", async () => {
    app = await startApp();
    for (const path of [
      "/",
      "/assets/a.js",
      "/some/route",
      "/healthz",
      "/mcp/x",
    ]) {
      const res = await get(path, html);
      expect(res.headers["content-security-policy"], path).toBeUndefined();
    }
  });
});
