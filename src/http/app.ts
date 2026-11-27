import express, { type Express, type Router } from "express";
import type { createServer } from "../server.js";
import type { KeyVault } from "../vault/index.js";
import type { HttpConfig } from "./config.js";
import { errorHandler, methodNotAllowed, notFound } from "./errors.js";
import { hostAndOrigin, requireJson, securityHeaders } from "./guards.js";
import { healthz, readyz } from "./health.js";
import { mcpRoute, notFoundGate } from "./mcp-route.js";
import { createFixedWindowLimiter } from "./rate-limit.js";
import { staticUi } from "./static-ui.js";
import { requestLog } from "./request-log.js";

export interface HttpAppDeps {
  vault: Pick<KeyVault, "resolve" | "ping">;
  dcm: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch };
  config: HttpConfig;
  /** portal-api's router, mounted at /api behind the same guards (H16). */
  apiRouter?: Router;
  /** Where log lines go (one JSON object per line). Default: stdout. */
  log?: (line: string) => void;
  /** How long /readyz waits for vault.ping(). Default: 2000 ms. */
  readyTimeoutMs?: number;
  /** Clock for rate-limit windows, in ms. Default: Date.now. */
  now?: () => number;
  /** Test seam for the per-request McpServer lifecycle. */
  createServer?: typeof createServer;
}

/** Builds the HTTP app. It never listens; main.ts and tests do that. */
export function createHttpApp(deps: HttpAppDeps): Express {
  const log = deps.log ?? ((line) => void process.stdout.write(`${line}\n`));
  const app = express();
  app.disable("x-powered-by");
  app.set("etag", false);
  app.set("trust proxy", deps.config.trustProxy);

  const windowMs = 60_000;
  const clock = deps.now && { now: deps.now };
  const perUser = createFixedWindowLimiter({
    limit: deps.config.rateLimitPerToken,
    windowMs,
    ...clock,
  });
  const notFoundPerIp = createFixedWindowLimiter({
    limit: deps.config.notFoundLimitPerIp,
    windowMs,
    ...clock,
  });

  // Order matters (SPEC-http-transport.md, "Request flow"): cheap checks
  // first, and nothing before the vault lookup reads the token.
  app.use(requestLog(log));
  app.use(securityHeaders);
  // Health endpoints come before the Host guard so probes that send
  // `Host: <ip>` work (decided at Checkpoint B). They read no token.
  app.get("/healthz", healthz);
  app.get("/readyz", readyz(deps.vault, deps.readyTimeoutMs ?? 2000));
  app.use(hostAndOrigin(deps.config.publicBaseUrl));

  app
    .route("/mcp/:token")
    .post(
      notFoundGate(notFoundPerIp),
      requireJson,
      express.json({ limit: "256kb" }),
      mcpRoute({
        vault: deps.vault,
        dcm: deps.dcm,
        perUser,
        notFoundPerIp,
        unauthorizedMessage:
          "DCM rejected your stored API key (401). " +
          `Register your current key at ${deps.config.publicBaseUrl}.`,
        ...(deps.createServer && { createServer: deps.createServer }),
      }),
    )
    .all(methodNotAllowed);

  if (deps.apiRouter) app.use("/api", deps.apiRouter);
  if (deps.config.portalUiDir) {
    app.use(...staticUi(deps.config.portalUiDir, deps.config.portalNotice));
  }

  // `/mcp`, `/mcp/` and `/mcp/<token>/<more>` (H19), and every other path no
  // route matches: one fixed 404 that never echoes the path.
  app.use(notFound);
  app.use(errorHandler(log));

  return app;
}
