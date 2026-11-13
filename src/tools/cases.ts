import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DcmClient } from "../dcm-client.js";
import {
  READ_ONLY,
  caseIdSchema,
  fullResponseSchema,
  paginationQuery,
  paginationShape,
  toResult,
} from "./shared.js";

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

  server.registerTool(
    "xbit_list_cases",
    {
      title: "List cases",
      description:
        "List DCM cases visible to the current user, one page at a time. There is no text search: page with start/length, or use xbit_find_case_by_number when you know the case number.",
      inputSchema: { ...paginationShape, fullResponse: fullResponseSchema },
      annotations: READ_ONLY,
    },
    async ({ fullResponse, ...page }) =>
      toResult(() =>
        dcm.get("/api/v1/case", {
          ...paginationQuery(page),
          "full-response": fullResponse,
        }),
      ),
  );

  server.registerTool(
    "xbit_get_case",
    {
      title: "Get case",
      description:
        "Fetch one DCM case by its numeric case id. The case id is not the case number; if you only have a case number, call xbit_find_case_by_number first.",
      inputSchema: { caseId: caseIdSchema, fullResponse: fullResponseSchema },
      annotations: READ_ONLY,
    },
    async ({ caseId, fullResponse }) =>
      toResult(
        () =>
          dcm.get(`/api/v1/case/${caseId}`, { "full-response": fullResponse }),
        { entity: "case", ref: `case id ${caseId}` },
      ),
  );

  server.registerTool(
    "xbit_find_case_by_number",
    {
      title: "Find case by case number",
      description:
        "Look up a DCM case by its human-facing case number (letters, numbers and symbols, e.g. 2026-CF-0142). The result includes the numeric case id that other tools take as caseId.",
      inputSchema: {
        caseNumber: z
          .string()
          .trim()
          .min(1)
          .describe("The case number exactly as shown in DCM."),
      },
      annotations: READ_ONLY,
    },
    async ({ caseNumber }) =>
      toResult(
        () =>
          dcm.get(
            `/api/v1/case/by-case-number/${encodeURIComponent(caseNumber)}`,
          ),
        { entity: "case", ref: `case number "${caseNumber}"` },
      ),
  );
}
