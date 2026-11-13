import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DcmClient } from "../dcm-client.js";
import {
  READ_ONLY,
  caseIdSchema,
  idSchema,
  paginationQuery,
  paginationShape,
  toResult,
} from "./shared.js";

interface CaseScopedRecord {
  /** Tool name suffix and API path segment, e.g. "memo". */
  resource: string;
  /** Singular label used in titles and 404s, e.g. "memo". */
  noun: string;
  /** Plural label used in list titles, e.g. "memos". */
  plural: string;
}

/**
 * Memos and expenses share one shape: a paginated list, a per-case list
 * (`/{resource}/case/{caseId}`, which takes no pagination) and get-by-id.
 */
function registerCaseScoped(
  server: McpServer,
  dcm: DcmClient,
  { resource, noun, plural }: CaseScopedRecord,
) {
  const base = `/api/v1/${resource}`;

  server.registerTool(
    `xbit_list_${plural}`,
    {
      title: `List ${plural}`,
      description:
        `List DCM ${plural}. Without caseId, returns one page of all ${plural} visible to the current user. ` +
        `With caseId, returns every ${noun} on that case; pagination inputs are ignored in that mode. ` +
        `caseId is the numeric case id, not the case number: resolve a case number with xbit_find_case_by_number first.`,
      inputSchema: { ...paginationShape, caseId: caseIdSchema.optional() },
      annotations: READ_ONLY,
    },
    async ({ caseId, ...page }) =>
      caseId === undefined
        ? toResult(() => dcm.get(base, paginationQuery(page)))
        : toResult(() => dcm.get(`${base}/case/${caseId}`), {
            entity: "case",
            ref: `case id ${caseId}`,
          }),
  );

  server.registerTool(
    `xbit_get_${resource}`,
    {
      title: `Get ${noun}`,
      description: `Fetch one DCM ${noun} by its numeric id.`,
      inputSchema: { id: idSchema },
      annotations: READ_ONLY,
    },
    async ({ id }) =>
      toResult(() => dcm.get(`${base}/${id}`), {
        entity: noun,
        ref: `id ${id}`,
      }),
  );
}

export function registerRecordTools(server: McpServer, dcm: DcmClient) {
  registerCaseScoped(server, dcm, {
    resource: "memo",
    noun: "memo",
    plural: "memos",
  });
  registerCaseScoped(server, dcm, {
    resource: "expense",
    noun: "expense",
    plural: "expenses",
  });
}
