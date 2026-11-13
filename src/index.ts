#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, loadConfig } from "./config.js";
import { DcmClient } from "./dcm-client.js";
import { createServer } from "./server.js";

// stdout carries the MCP protocol; every diagnostic goes to stderr.
async function main() {
  const config = loadConfig();
  const server = createServer(new DcmClient(config));
  await server.connect(new StdioServerTransport());
  // Don't log config.baseUrl: deployments may treat the DCM host as private.
  console.error("xbit-mcp-server running on stdio");
}

main().catch((err: unknown) => {
  console.error(
    err instanceof ConfigError
      ? err.message
      : `xbit-mcp-server failed to start: ${err instanceof Error ? err.name : "unknown error"}`,
  );
  process.exit(1);
});
