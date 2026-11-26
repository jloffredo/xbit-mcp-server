import type { Express } from "express";
import { createPortalApiRouter } from "../portal-api/index.js";
import type { KeyVault } from "../vault/index.js";
import { createHttpApp } from "./app.js";
import type { HttpModeConfig } from "./config.js";

export interface HttpModeAppDeps {
  config: Pick<HttpModeConfig, "app" | "dcm" | "portal">;
  vault: KeyVault;
  /** Test seam: the DCM fetch, for both /mcp and portal-api. */
  dcmFetch?: typeof fetch;
  /** Where log lines go. Default: stdout. */
  log?: (line: string) => void;
}

/**
 * The whole HTTP-mode app from validated config: the transport with the
 * portal-api router mounted at /api (SPEC-portal-api P14). main.ts calls it;
 * tests call it with an in-memory vault.
 */
export function createHttpModeApp(deps: HttpModeAppDeps): Express {
  const { config, vault } = deps;
  const dcm = { ...config.dcm, ...(deps.dcmFetch && { fetch: deps.dcmFetch }) };
  const log = deps.log && { log: deps.log };
  const apiRouter = createPortalApiRouter({
    vault,
    dcm,
    publicBaseUrl: config.app.publicBaseUrl,
    limits: {
      perIp: config.portal.rateLimitPerIp,
      keyRejectPerIp: config.portal.keyRejectLimitPerIp,
    },
    ...log,
  });
  return createHttpApp({ vault, dcm, config: config.app, apiRouter, ...log });
}
