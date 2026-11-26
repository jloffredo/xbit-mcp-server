import type { RequestHandler, Response } from "express";
import { clientIp, setApiLogFields } from "../http/request-log.js";
import type { FixedWindowLimiter } from "../http/rate-limit.js";
import type { KeyVault } from "../vault/index.js";
import { PortalError, sendOk, sendPortalError } from "./errors.js";
import { sendRateLimited } from "./limits.js";
import type { VerifiedUser } from "./verify-key.js";

export interface RouteDeps {
  /** Throws PortalError; bound to the DCM settings by the router. */
  verifyKey: (apiKey: string) => Promise<VerifiedUser>;
  vault: Pick<KeyVault, "upsertKey" | "reissueToken" | "revoke" | "status">;
  publicBaseUrl: string;
  /** Counts DCM 401/403 answers per client IP (P9). */
  rejected: FixedWindowLimiter;
}

type UserHandler = (
  user: VerifiedUser,
  apiKey: string,
  res: Response,
) => Promise<void>;

/**
 * Every endpoint: verify the key with DCM first (P6), log the user it belongs
 * to, then run the one vault call. `dcmUserId` only ever comes from /me.
 */
function withVerifiedUser(
  deps: RouteDeps,
  handle: UserHandler,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const apiKey = res.locals.apiKey as string; // set by parseBody
      const user = await deps.verifyKey(apiKey);
      setApiLogFields(res, { dcmUserId: user.dcmUserId });
      await handle(user, apiKey, res);
    } catch (err) {
      // P9: a key DCM rejected counts against this IP; the one that goes
      // over the limit already gets 429.
      if (err instanceof PortalError && err.code === "key_rejected") {
        const limit = deps.rejected.take(clientIp(req));
        if (limit.limited) {
          sendRateLimited(res, limit);
          return;
        }
      }
      next(err); // portalErrorHandler: PortalError / Vault* → fixed bodies
    }
  };
}

const mcpUrl = (deps: RouteDeps, token: string) =>
  `${deps.publicBaseUrl}/mcp/${token}`;

/** POST /api/v1/registration: register, or replace the stored key (P1, P2). */
export const registrationRoute = (deps: RouteDeps) =>
  withVerifiedUser(deps, async (user, apiKey, res) => {
    const result = await deps.vault.upsertKey(user.dcmUserId, apiKey);
    if (result.status === "created") {
      sendOk(res, 201, {
        status: "created",
        ...user,
        mcpUrl: mcpUrl(deps, result.token),
      });
      return;
    }
    sendOk(res, 200, { status: "updated", ...user });
  });

/** POST /api/v1/registration/status: timestamps only (P5). */
export const statusRoute = (deps: RouteDeps) =>
  withVerifiedUser(deps, async (user, _apiKey, res) => {
    const entry = await deps.vault.status(user.dcmUserId);
    if (entry === null) {
      sendOk(res, 200, { registered: false, ...user });
      return;
    }
    sendOk(res, 200, {
      registered: true,
      ...user,
      createdAt: entry.createdAt.toISOString(),
      keyUpdatedAt: entry.keyUpdatedAt.toISOString(),
      tokenIssuedAt: entry.tokenIssuedAt.toISOString(),
      lastUsedAt: entry.lastUsedAt?.toISOString() ?? null,
      expiresAt: entry.expiresAt.toISOString(),
    });
  });

/** POST /api/v1/registration/reissue: a new token; the old URL dies (P3). */
export const reissueRoute = (deps: RouteDeps) =>
  withVerifiedUser(deps, async (user, _apiKey, res) => {
    const token = await deps.vault.reissueToken(user.dcmUserId);
    if (token === null) {
      sendPortalError(res, "not_registered");
      return;
    }
    sendOk(res, 200, {
      status: "reissued",
      ...user,
      mcpUrl: mcpUrl(deps, token),
    });
  });

/** POST /api/v1/registration/revoke: delete the entry and its key (P4). */
export const revokeRoute = (deps: RouteDeps) =>
  withVerifiedUser(deps, async (user, _apiKey, res) => {
    if (!(await deps.vault.revoke(user.dcmUserId))) {
      sendPortalError(res, "not_registered");
      return;
    }
    sendOk(res, 200, { status: "revoked", ...user });
  });
