import type { RequestHandler } from "express";
import { sendRpcError } from "./errors.js";

/** H12: on every response, set before anything else can answer. */
export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.set({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  next();
};

/**
 * H7: the Host must be PUBLIC_BASE_URL's host, and an Origin, if sent, must be
 * its origin. This blocks DNS rebinding and cross-site browser calls. Agents
 * send no Origin. Runs before anything touches the vault.
 */
export function hostAndOrigin(publicBaseUrl: string): RequestHandler {
  const { host, origin } = new URL(publicBaseUrl);
  return (req, res, next) => {
    const reqHost = req.headers.host?.toLowerCase();
    const reqOrigin = req.headers.origin;
    if (reqHost !== host || (reqOrigin !== undefined && reqOrigin !== origin)) {
      sendRpcError(res, 403);
      return;
    }
    next();
  };
}

/** H8: MCP POST bodies must be JSON (charset parameters allowed). */
export const requireJson: RequestHandler = (req, res, next) => {
  if (!req.is("application/json")) {
    sendRpcError(res, 415);
    return;
  }
  next();
};
