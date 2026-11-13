import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DcmClient } from "./dcm-client.js";
import { registerCaseTools } from "./tools/cases.js";

// src/ and dist/ both sit one level below package.json.
const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};

export function createServer(dcm: DcmClient): McpServer {
  const server = new McpServer({ name: "xbit-mcp-server", version });
  registerCaseTools(server, dcm);
  return server;
}
