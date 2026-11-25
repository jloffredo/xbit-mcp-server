import type { RequestHandler } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { DcmClient } from "../dcm-client.js";
import { createServer as createMcpServer } from "../server.js";
import type { KeyVault } from "../vault/index.js";
import { notFound, sendRpcError } from "./errors.js";
import type { FixedWindowLimiter } from "./rate-limit.js";
import { clientIp, rpcSummary, setResolvedLogFields } from "./request-log.js";

export interface McpRouteDeps {
  vault: Pick<KeyVault, "resolve">;
  dcm: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch };
  /** Tool-result text when DCM rejects a stored key (H10). */
  unauthorizedMessage: string;
  /** Requests per DCM user (H11). Keyed by user id, never by token. */
  perUser: FixedWindowLimiter;
  /** Counts each token that didn't resolve, per client IP (H11). */
  notFoundPerIp: FixedWindowLimiter;
  /** Overridable so tests can observe the per-request lifecycle. */
  createServer?: typeof createMcpServer;
}

/**
 * POST /mcp/:token. Stateless: every request gets its own DcmClient (holding
 * that user's key), McpServer and transport, all closed when the response
 * closes. The token is read here only and goes only to vault.resolve.
 */
export function mcpRoute(
  deps: McpRouteDeps,
): RequestHandler<{ token: string }> {
  const createServer = deps.createServer ?? createMcpServer;

  return async (req, res, next) => {
    try {
      const entry = await deps.vault.resolve(req.params.token);
      if (!entry) {
        deps.notFoundPerIp.take(clientIp(req));
        notFound(req, res, next);
        return;
      }
      setResolvedLogFields(res, {
        dcmUserId: entry.dcmUserId,
        ...rpcSummary(req.body),
      });
      const perUser = deps.perUser.take(entry.dcmUserId);
      if (perUser.limited) {
        sendRpcError(res, 429, {
          "Retry-After": String(perUser.retryAfterSeconds),
        });
        return;
      }

      const dcm = new DcmClient({
        ...deps.dcm,
        apiKey: entry.apiKey,
        unauthorizedMessage: deps.unauthorizedMessage,
      });
      const server = createServer(dcm);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void transport.close().finally(() => server.close());
      });

      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      next(err); // errorHandler maps it to a fixed body.
    }
  };
}

/**
 * H11: an IP that already had too many 404s gets 429 before the request body
 * is parsed or the vault is asked.
 */
export function notFoundGate(limiter: FixedWindowLimiter): RequestHandler {
  return (req, res, next) => {
    const { limited, retryAfterSeconds } = limiter.check(clientIp(req));
    if (limited) {
      sendRpcError(res, 429, { "Retry-After": String(retryAfterSeconds) });
      return;
    }
    next();
  };
}
