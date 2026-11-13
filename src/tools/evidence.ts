import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DcmClient } from "../dcm-client.js";
import {
  READ_ONLY,
  fullResponseSchema,
  idSchema,
  paginationQuery,
  paginationShape,
  toResult,
} from "./shared.js";

export function registerEvidenceTools(server: McpServer, dcm: DcmClient) {
  server.registerTool(
    "xbit_list_evidence",
    {
      title: "List evidence",
      description:
        "List DCM evidence items visible to the current user, one page at a time.",
      inputSchema: { ...paginationShape, fullResponse: fullResponseSchema },
      annotations: READ_ONLY,
    },
    async ({ fullResponse, ...page }) =>
      toResult(() =>
        dcm.get("/api/v1/evidence", {
          ...paginationQuery(page),
          "full-response": fullResponse,
        }),
      ),
  );

  server.registerTool(
    "xbit_get_evidence",
    {
      title: "Get evidence item",
      description: "Fetch one DCM evidence item by its numeric id.",
      inputSchema: { id: idSchema, fullResponse: fullResponseSchema },
      annotations: READ_ONLY,
    },
    async ({ id, fullResponse }) =>
      toResult(
        () =>
          dcm.get(`/api/v1/evidence/${id}`, { "full-response": fullResponse }),
        { entity: "evidence item", ref: `id ${id}` },
      ),
  );

  server.registerTool(
    "xbit_list_chain_of_custody",
    {
      title: "List chain-of-custody records",
      description:
        "List DCM chain-of-custody records (intake, exchange, disposal), one page at a time. Resolve type and reason codes with xbit_get_lookup.",
      inputSchema: paginationShape,
      annotations: READ_ONLY,
    },
    async (page) =>
      toResult(() =>
        dcm.get("/api/v1/chain-of-custody", paginationQuery(page)),
      ),
  );

  server.registerTool(
    "xbit_get_chain_of_custody",
    {
      title: "Get chain-of-custody record",
      description: "Fetch one DCM chain-of-custody record by its numeric id.",
      inputSchema: { id: idSchema },
      annotations: READ_ONLY,
    },
    async ({ id }) =>
      toResult(() => dcm.get(`/api/v1/chain-of-custody/${id}`), {
        entity: "chain-of-custody record",
        ref: `id ${id}`,
      }),
  );
}
