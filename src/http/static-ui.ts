import express, { type RequestHandler } from "express";

/** Paths the UI must never answer, even if the build has files there (H16). */
const RESERVED = /^\/(mcp|api|healthz|readyz)(\/|$)/;

/**
 * H16: the built portal-ui. Files are served as-is, and any other GET or HEAD
 * that accepts HTML gets index.html (SPA fallback). Dotfiles are never served,
 * directories never redirect, and caching headers are left to securityHeaders
 * (no-store), which express.static and sendFile would otherwise override.
 */
export function staticUi(dir: string): RequestHandler[] {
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
    void files(req, res, next);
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
