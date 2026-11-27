import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ConfigError } from "../../src/config.js";
import {
  indexWithNotice,
  PORTAL_UI_CSP,
  staticUi,
} from "../../src/http/static-ui.js";
import { rawRequest, startApp } from "./helpers.js";

// SPEC-exposure X15: PORTAL_NOTICE adds one fixed meta tag to index.html, and
// changes nothing else.

const INDEX =
  '<!doctype html><html><head><meta charset="UTF-8"><title>portal</title></head><body><div id="root"></div></body></html>';
const META = '<meta name="xbit-portal-notice" content="sandbox-demo">';
const WITH_NOTICE = INDEX.replace("</head>", `${META}</head>`);

const uiDir = mkdtempSync(join(tmpdir(), "portal-notice-test-"));
writeFileSync(join(uiDir, "index.html"), INDEX);
mkdirSync(join(uiDir, "assets"));
writeFileSync(join(uiDir, "assets", "a.js"), "console.log(1)");
const noHeadDir = join(uiDir, "no-head");
mkdirSync(noHeadDir);
writeFileSync(join(noHeadDir, "index.html"), "<!doctype html><p>hi</p>");
afterAll(() => rmSync(uiDir, { recursive: true, force: true }));

let app: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function request(path: string, method = "GET", accept = "text/html") {
  const host = new URL(app!.url).host;
  return rawRequest(app!.url, { method, path, headers: { host, accept } });
}

const PAGES = ["/", "/index.html", "/some/deep/link"];

describe("X15: portal notice", () => {
  it("adds the meta tag exactly once to /, /index.html and a deep link", async () => {
    app = await startApp({
      config: { portalUiDir: uiDir, portalNotice: "sandbox-demo" },
    });
    for (const path of PAGES) {
      const res = await request(path);
      expect(res.status, path).toBe(200);
      expect(res.body, path).toBe(WITH_NOTICE);
      expect(res.body.split(META), path).toHaveLength(2);
    }
  });

  it("keeps the CSP and every other header the same as without a notice", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    const plain = await Promise.all(PAGES.map((p) => request(p)));
    await app.close();
    app = await startApp({
      config: { portalUiDir: uiDir, portalNotice: "sandbox-demo" },
    });
    for (const [i, path] of PAGES.entries()) {
      const res = await request(path);
      expect(res.headers["content-security-policy"], path).toBe(PORTAL_UI_CSP);
      const strip = (h: Record<string, unknown>) => {
        // Only the length differs, and Accept-Ranges: the in-memory page
        // doesn't support range requests, so it doesn't claim to.
        const {
          date: _d,
          "content-length": _l,
          "accept-ranges": _r,
          ...rest
        } = h;
        return rest;
      };
      expect(strip(res.headers), path).toEqual(strip(plain[i]!.headers));
      expect(res.headers["accept-ranges"], path).toBeUndefined();
      expect(Number(res.headers["content-length"]), path).toBe(
        Buffer.byteLength(WITH_NOTICE),
      );
    }
  });

  it("answers HEAD with the headers and no body", async () => {
    app = await startApp({
      config: { portalUiDir: uiDir, portalNotice: "sandbox-demo" },
    });
    for (const path of PAGES) {
      const res = await request(path, "HEAD");
      expect(res.status, path).toBe(200);
      expect(res.body, path).toBe("");
      expect(Number(res.headers["content-length"]), path).toBe(
        Buffer.byteLength(WITH_NOTICE),
      );
    }
  });

  it("leaves other files alone", async () => {
    app = await startApp({
      config: { portalUiDir: uiDir, portalNotice: "sandbox-demo" },
    });
    const res = await request("/assets/a.js", "GET", "*/*");
    expect(res.body).toBe("console.log(1)");
  });

  it("without a notice, serves index.html byte for byte as built", async () => {
    app = await startApp({ config: { portalUiDir: uiDir } });
    for (const path of PAGES) {
      expect((await request(path)).body, path).toBe(INDEX);
    }
  });

  it("refuses an index.html without </head>, at startup", () => {
    expect(() => staticUi(noHeadDir, "sandbox-demo")).toThrow(ConfigError);
    expect(() => staticUi(noHeadDir, "sandbox-demo")).toThrow(
      "PORTAL_NOTICE needs an index.html with a </head> tag",
    );
    expect(() => staticUi(noHeadDir)).not.toThrow();
  });

  it("inserts before the first </head> only", () => {
    expect(
      indexWithNotice("<head></head><p></head></p>", "sandbox-demo").toString(),
    ).toBe(`<head>${META}</head><p></head></p>`);
  });
});
