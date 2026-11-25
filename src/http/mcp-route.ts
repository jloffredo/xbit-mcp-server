import type { RequestHandler } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { DcmClient } from "../dcm-client.js";
import { createServer as createMcpServer } from "../server.js";
import type { KeyVault } from "../vault/index.js";

export interface McpRouteDeps {
  vault: Pick<KeyVault, "resolve">;
  dcm: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch };
  /** Tool-result text when DCM rejects a stored key (H10). */
  unauthorizedMessage: string;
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
        res.status(404).end(); // Fixed JSON-RPC body arrives in Task 3.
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
      next(err); // Mapped to fixed bodies in Task 3; never surfaced as text.
    }
  };
}
