import { readFileSync } from "node:fs";
import { join } from "node:path";
import express, { type RequestHandler, type Response } from "express";
import { ConfigError } from "../config.js";
import { NO_HEAD_END, type PortalNotice } from "./config.js";

/** Paths the UI must never answer, even if the build has files there (H16). */
const RESERVED = /^\/(mcp|api|healthz|readyz)(\/|$)/;

/**
 * SPEC-portal-ui U12: on every UI response (files and the SPA fallback), and
 * on nothing else. The UI has no inline script or style, so nothing needs
 * `'unsafe-inline'` or a nonce.
 */
export const PORTAL_UI_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "font-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const CSP = "Content-Security-Policy";

/**
 * SPEC-exposure X15: index.html with one meta tag naming the notice, inserted
 * before </head>. The content is always one of PORTAL_NOTICES, never free text.
 */
export function indexWithNotice(html: string, notice: PortalNotice): Buffer {
  const at = html.indexOf("</head>");
  if (at < 0) {
    throw new ConfigError(
      `Invalid HTTP configuration:\n  - PORTAL_NOTICE ${NO_HEAD_END}`,
    );
  }
  const meta = `<meta name="xbit-portal-notice" content="${notice}">`;
  return Buffer.from(html.slice(0, at) + meta + html.slice(at), "utf8");
}

/**
 * H16: the built portal-ui. Files are served as-is, and any other GET or HEAD
 * that accepts HTML gets index.html (SPA fallback). Dotfiles are never served,
 * directories never redirect, and caching headers are left to securityHeaders
 * (no-store), which express.static and sendFile would otherwise override.
 */
export function staticUi(dir: string, notice?: PortalNotice): RequestHandler[] {
  // Read once at startup: without a notice, index.html is served as built.
  const index = notice
    ? indexWithNotice(readFileSync(join(dir, "index.html"), "utf8"), notice)
    : undefined;
  // Node drops the body itself for HEAD.
  const sendIndex = (res: Response, body: Buffer) => {
    res.status(200);
    // Same as sendFile, minus Accept-Ranges: this body has no range support.
    res.set("Content-Type", "text/html; charset=utf-8");
    res.set("Content-Length", String(body.length));
    res.end(body);
  };

  const files = express.static(dir, {
    dotfiles: "ignore",
    index: false,
    redirect: false,
    cacheControl: false,
    etag: false,
    lastModified: false,
  });

  const skipReserved: RequestHandler = (req, res, next) => {
    if (RESERVED.test(req.path)) {
      next();
      return;
    }
    // Set before express.static can answer, and taken off again if it
    // finds no file, so a 404 that follows doesn't carry it.
    res.set(CSP, PORTAL_UI_CSP);
    if (
      index &&
      req.path === "/index.html" &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      sendIndex(res, index);
      return;
    }
    void files(req, res, (err?: unknown) => {
      res.removeHeader(CSP);
      next(err);
    });
  };

  const spaFallback: RequestHandler = (req, res, next) => {
    const navigation =
      (req.method === "GET" || req.method === "HEAD") &&
      !RESERVED.test(req.path) &&
      !req.path.split("/").some((segment) => segment.startsWith(".")) &&
      req.accepts(["html", "json"]) === "html";
    if (!navigation) {
      next();
      return;
    }
    res.set(CSP, PORTAL_UI_CSP);
    if (index) {
      sendIndex(res, index);
      return;
    }
    res.sendFile("index.html", {
      root: dir,
      dotfiles: "deny",
      cacheControl: false,
      etag: false,
      lastModified: false,
    });
  };

  return [skipReserved, spaFallback];
}
