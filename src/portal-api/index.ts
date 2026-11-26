import express, { Router } from "express";
import type { KeyVault } from "../vault/index.js";
import { parseBody } from "./body.js";
import { apiNotFound, portalErrorHandler } from "./errors.js";
import { registrationRoute } from "./routes.js";
import { verifyKey } from "./verify-key.js";

export interface PortalApiDeps {
  vault: Pick<KeyVault, "upsertKey" | "reissueToken" | "revoke" | "status">;
  dcm: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch };
  /** Builds mcpUrl. */
  publicBaseUrl: string;
  /** Where the vault_integrity_failure event goes. Default: stdout. */
  log?: (line: string) => void;
  /** Clock for the limiter windows (Task 5). Default: Date.now. */
  now?: () => number;
}

/**
 * The /api router. http-transport mounts it behind its log, headers and
 * Host/Origin guard. It ends with its own 404 and error handler, so every
 * failure gets the portal error contract (P10). It never reads env.
 */
export function createPortalApiRouter(deps: PortalApiDeps): Router {
  const log = deps.log ?? ((line) => void process.stdout.write(`${line}\n`));
  const routeDeps = {
    verifyKey: (apiKey: string) => verifyKey(deps.dcm, apiKey),
    vault: deps.vault,
    publicBaseUrl: deps.publicBaseUrl,
  };

  // Exact paths: `/v1/registration/` and `/v1/Registration` are 404s.
  const router = Router({ caseSensitive: true, strict: true });
  const jsonBody = express.json({ limit: "4kb", strict: true });

  router.post(
    "/v1/registration",
    jsonBody,
    parseBody,
    registrationRoute(routeDeps),
  );

  router.use(apiNotFound);
  router.use(portalErrorHandler(log));
  return router;
}
