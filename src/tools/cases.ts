import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DcmClient } from "../dcm-client.js";
import { READ_ONLY, toResult } from "./shared.js";

export function registerCaseTools(server: McpServer, dcm: DcmClient) {
  server.registerTool(
    "xbit_whoami",
    {
      title: "Who am I",
      description:
        "Return the DCM user that the configured API key belongs to. Use it to check connectivity and permissions.",
      annotations: READ_ONLY,
    },
    async () => toResult(() => dcm.get("/api/v1/me")),
  );
}
