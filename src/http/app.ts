import express, { type Express } from "express";
import type { createServer } from "../server.js";
import type { KeyVault } from "../vault/index.js";
import type { HttpConfig } from "./config.js";
import { mcpRoute } from "./mcp-route.js";

export interface HttpAppDeps {
  vault: Pick<KeyVault, "resolve">;
  dcm: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch };
  config: HttpConfig;
  /** Test seam for the per-request McpServer lifecycle. */
  createServer?: typeof createServer;
}

/** Builds the HTTP app. It never listens; main.ts and tests do that. */
export function createHttpApp(deps: HttpAppDeps): Express {
  const app = express();

  app.post(
    "/mcp/:token",
    express.json({ limit: "256kb" }),
    mcpRoute({
      vault: deps.vault,
      dcm: deps.dcm,
      unauthorizedMessage:
        "DCM rejected your stored API key (401). " +
        `Register your current key at ${deps.config.publicBaseUrl}.`,
      ...(deps.createServer && { createServer: deps.createServer }),
    }),
  );

  return app;
}
