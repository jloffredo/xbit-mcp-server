// SPEC-portal-ui U13: the build must fit the U12 CSP. Pure rules, so they can
// be tested without a build; check-build.mjs reads the files and calls them.

/**
 * URL strings React DOM carries that are never fetched: XML namespace URIs,
 * and the base of its production error messages (text only). Exact matches.
 */
export const ALLOWED_URLS = [
  "http://www.w3.org/1999/xhtml",
  "http://www.w3.org/2000/svg",
  "http://www.w3.org/1998/Math/MathML",
  "http://www.w3.org/1999/xlink",
  "http://www.w3.org/XML/1998/namespace",
  "https://react.dev/errors/",
];

/** React appends the error number: `https://react.dev/errors/418`. */
const REACT_ERROR_CODE = /(?<=^https:\/\/react\.dev\/errors\/)\d+$/;

/** @typedef {{ rule: string, test: (text: string) => boolean }} Rule */

/** @type {Rule[]} */
const HTML_RULES = [
  {
    rule: "inline <script> body",
    test: (t) =>
      [...t.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].some(
        ([, attrs = "", body = ""]) =>
          body.trim() !== "" || !/\bsrc\s*=/i.test(attrs),
      ),
  },
  { rule: "<style> element", test: (t) => /<style\b/i.test(t) },
  { rule: "style= attribute", test: (t) => /\sstyle\s*=/i.test(t) },
  { rule: "on*= attribute", test: (t) => /\son[a-z]+\s*=/i.test(t) },
  { rule: "absolute http(s): URL", test: (t) => /https?:/i.test(t) },
];

/** @type {Rule[]} */
const ASSET_RULES = [
  {
    rule: "http(s) URL",
    test: (t) =>
      [...t.matchAll(/https?:\/\/[^\s"'`)\\]*/gi)].some(
        ([url]) => !ALLOWED_URLS.includes(url.replace(REACT_ERROR_CODE, "")),
      ),
  },
  { rule: "eval", test: (t) => /\beval\s*\(/.test(t) },
  { rule: "new Function", test: (t) => /\bnew\s+Function\b/.test(t) },
];

/**
 * @param {Record<string, string>} files build-relative path → text
 * @returns {string[]} one "path: rule" line per failure; empty means pass
 */
export function checkBuild(files) {
  /** @type {string[]} */
  const failures = [];
  if (!("index.html" in files)) failures.push("index.html: missing");
  for (const [path, text] of Object.entries(files)) {
    const rules =
      path === "index.html"
        ? HTML_RULES
        : /\.(m?js|css)$/.test(path)
          ? ASSET_RULES
          : [];
    for (const { rule, test } of rules) {
      if (test(text)) failures.push(`${path}: ${rule}`);
    }
  }
  return failures;
}
