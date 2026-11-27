import { describe, expect, test } from "vitest";
import { checkBuild } from "../scripts/check-build-rules.mjs";

const SHELL = `<!doctype html><html><head><title>t</title>
<script type="module" crossorigin src="/assets/index-a.js"></script>
<link rel="stylesheet" href="/assets/style-a.css"></head>
<body><noscript>JS needed</noscript><div id="root"></div></body></html>`;

describe("U13: check:build rules", () => {
  test("passes a shell with one external module script", () => {
    expect(
      checkBuild({
        "index.html": SHELL,
        "assets/index-a.js":
          'const n="http://www.w3.org/2000/svg";const e="https://react.dev/errors/"+1;const f="https://react.dev/errors/418"',
        "assets/style-a.css": "body{margin:0}",
      }),
    ).toEqual([]);
  });

  test.each([
    [
      "inline <script> body",
      SHELL.replace("<title>", "<script>alert(1)</script><title>"),
    ],
    [
      "inline <script> body",
      SHELL.replace("<title>", "<script></script><title>"),
    ],
    ["<style> element", SHELL.replace("<title>", "<style>p{}</style><title>")],
    [
      "style= attribute",
      SHELL.replace('<div id="root">', '<div id="root" style="color:red">'),
    ],
    [
      "on*= attribute",
      SHELL.replace('<div id="root">', '<div id="root" onclick="x()">'),
    ],
    [
      "absolute http(s): URL",
      SHELL.replace("/assets/index-a.js", "https://cdn.example/a.js"),
    ],
  ])("index.html fails on %s", (rule, html) => {
    expect(checkBuild({ "index.html": html })).toEqual([`index.html: ${rule}`]);
  });

  test.each([
    ["http(s) URL", 'fetch("https://evil.example/x")'],
    ["http(s) URL", 'const n="http://www.w3.org/2000/svg.example.com"'],
    ["http(s) URL", 'const e="https://react.dev/errors/1/../x"'],
    ["eval", "eval(code)"],
    ["new Function", 'new Function("return 1")'],
  ])("an asset fails on %s", (rule, js) => {
    expect(
      checkBuild({ "index.html": SHELL, "assets/index-a.js": js }),
    ).toEqual([`assets/index-a.js: ${rule}`]);
  });

  test("a CSS asset is checked too", () => {
    expect(
      checkBuild({
        "index.html": SHELL,
        "assets/style-a.css": "@import url(https://fonts.example/f.css);",
      }),
    ).toEqual(["assets/style-a.css: http(s) URL"]);
  });

  test("a missing index.html fails", () => {
    expect(checkBuild({})).toEqual(["index.html: missing"]);
  });
});
