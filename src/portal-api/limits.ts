import type { RequestHandler, Response } from "express";
import { clientIp } from "../http/request-log.js";
import {
  createFixedWindowLimiter,
  type FixedWindowLimiter,
  type LimitResult,
} from "../http/rate-limit.js";
import { sendPortalError } from "./errors.js";

export interface PortalLimits {
  /** `/api` requests per minute per client IP. */
  perIp: number;
  /** Rejected keys per 15 minutes per client IP before the IP is blocked. */
  keyRejectPerIp: number;
}

export interface PortalLimiters {
  perIp: FixedWindowLimiter;
  rejected: FixedWindowLimiter;
}

export const REJECTED_WINDOW_MS = 15 * 60_000;

/** P9: per process and in memory, like the transport's limits. */
export function createPortalLimiters(
  limits: PortalLimits,
  now?: () => number,
): PortalLimiters {
  const clock = now && { now };
  return {
    perIp: createFixedWindowLimiter({
      limit: limits.perIp,
      windowMs: 60_000,
      ...clock,
    }),
    rejected: createFixedWindowLimiter({
      limit: limits.keyRejectPerIp,
      windowMs: REJECTED_WINDOW_MS,
      ...clock,
    }),
  };
}

export function sendRateLimited(res: Response, limit: LimitResult): void {
  sendPortalError(res, "rate_limited", {
    "Retry-After": String(limit.retryAfterSeconds),
  });
}

/**
 * The router's first middleware, before route matching and body parsing:
 * every `/api` request counts (404s and 405s too), and an IP that is over
 * the rejected-key limit is stopped before DCM is called.
 */
export function limitsGate(limiters: PortalLimiters): RequestHandler {
  return (req, res, next) => {
    const ip = clientIp(req);
    const requests = limiters.perIp.take(ip);
    if (requests.limited) {
      sendRateLimited(res, requests);
      return;
    }
    const rejected = limiters.rejected.check(ip);
    if (rejected.limited) {
      sendRateLimited(res, rejected);
      return;
    }
    next();
  };
}
