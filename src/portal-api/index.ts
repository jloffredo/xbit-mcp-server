import { Router } from "express";
import type { KeyVault } from "../vault/index.js";
import { jsonBody, parseBody, requireJson } from "./body.js";
import {
  apiMethodNotAllowed,
  apiNotFound,
  portalErrorHandler,
} from "./errors.js";
import {
  registrationRoute,
  reissueRoute,
  revokeRoute,
  statusRoute,
} from "./routes.js";
import { verifyKey } from "./verify-key.js";
import {
  createPortalLimiters,
  limitsGate,
  type PortalLimits,
} from "./limits.js";

export interface PortalApiDeps {
  vault: Pick<KeyVault, "upsertKey" | "reissueToken" | "revoke" | "status">;
  dcm: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch };
  /** Builds mcpUrl. */
  publicBaseUrl: string;
  /** P9: per-IP request and rejected-key limits. */
  limits: PortalLimits;
  /** Where the vault_integrity_failure event goes. Default: stdout. */
  log?: (line: string) => void;
  /** Clock for the limiter windows. Default: Date.now. */
  now?: () => number;
}

/**
 * The /api router. http-transport mounts it behind its log, headers and
 * Host/Origin guard. It ends with its own 404 and error handler, so every
 * failure gets the portal error contract (P10). It never reads env.
 */
export function createPortalApiRouter(deps: PortalApiDeps): Router {
  const log = deps.log ?? ((line) => void process.stdout.write(`${line}\n`));
  const limiters = createPortalLimiters(deps.limits, deps.now);
  const routeDeps = {
    verifyKey: (apiKey: string) => verifyKey(deps.dcm, apiKey),
    vault: deps.vault,
    publicBaseUrl: deps.publicBaseUrl,
    rejected: limiters.rejected,
  };

  // Exact paths: `/v1/registration/` and `/v1/Registration` are 404s.
  const router = Router({ caseSensitive: true, strict: true });
  router.use(limitsGate(limiters)); // P9: before route matching and parsing
  // The transport's `/api` mount matches any case, so `/API/v1/registration`
  // reaches this router as `/v1/registration`. Only the exact prefix counts.
  router.use((req, res, next) => {
    if (req.baseUrl !== "/api") {
      apiNotFound(req, res, next);
      return;
    }
    next();
  });

  const routes = {
    "/v1/registration": registrationRoute,
    "/v1/registration/status": statusRoute,
    "/v1/registration/reissue": reissueRoute,
    "/v1/registration/revoke": revokeRoute,
  };
  for (const [path, route] of Object.entries(routes)) {
    router
      .route(path)
      .post(requireJson, jsonBody, parseBody, route(routeDeps))
      .all(apiMethodNotAllowed);
  }

  router.use(apiNotFound);
  router.use(portalErrorHandler(log));
  return router;
}
