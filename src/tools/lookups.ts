import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DcmClient } from "../dcm-client.js";
import {
  READ_ONLY,
  errorResult,
  idSchema,
  paginationQuery,
  paginationShapeWith,
  toResult,
} from "./shared.js";

interface Lookup {
  path: string;
  /** Whether the endpoint accepts start/length/sort-by/sort-direction. */
  paginated: boolean;
}

/** Reference lists used to resolve ids and codes found on DCM records. */
export const LOOKUPS = {
  agency_states: { path: "/api/v1/agency/state", paginated: false },
  case_types: { path: "/api/v1/case/type", paginated: true },
  case_permissions: { path: "/api/v1/case/permission", paginated: false },
  evidence_types: { path: "/api/v1/evidence/type", paginated: false },
  coc_intake_reasons: {
    path: "/api/v1/chain-of-custody/intake/reason",
    paginated: true,
  },
  coc_intake_types: {
    path: "/api/v1/chain-of-custody/intake/type",
    paginated: true,
  },
  coc_exchange_reasons: {
    path: "/api/v1/chain-of-custody/exchange/reason",
    paginated: true,
  },
  coc_exchange_types: {
    path: "/api/v1/chain-of-custody/exchange/type",
    paginated: true,
  },
  coc_disposal_reasons: {
    path: "/api/v1/chain-of-custody/disposal/reason",
    paginated: true,
  },
  coc_disposal_types: {
    path: "/api/v1/chain-of-custody/disposal/type",
    paginated: true,
  },
  expense_types: { path: "/api/v1/expense/type", paginated: false },
  expense_departments: { path: "/api/v1/expense/department", paginated: false },
  expense_consumables: { path: "/api/v1/expense/consumable", paginated: false },
  expense_labors: { path: "/api/v1/expense/labor", paginated: false },
  memo_types: { path: "/api/v1/memo/type", paginated: false },
  exam_results: { path: "/api/v1/forensic-tool/exam-result", paginated: true },
  forensic_software: {
    path: "/api/v1/forensic-tool/forensic-software",
    paginated: true,
  },
  groups: { path: "/api/v1/group", paginated: true },
  roles: { path: "/api/v1/role", paginated: false },
} as const satisfies Record<string, Lookup>;

// Reference lists are usually short, so default to the API's max page.
const LOOKUP_PAGE_SIZE = 100;

type LookupKind = keyof typeof LOOKUPS;
const LOOKUP_KINDS = Object.keys(LOOKUPS) as [LookupKind, ...LookupKind[]];

/** Form definitions (field lists) DCM uses to create records. */
export const FORMS = {
  case: "/api/v1/case/form",
  evidence: "/api/v1/evidence/form",
  coc_intake: "/api/v1/chain-of-custody/intake/form",
  coc_exchange: "/api/v1/chain-of-custody/exchange/form",
  coc_disposal: "/api/v1/chain-of-custody/disposal/form",
} as const;

type FormName = keyof typeof FORMS;
const FORM_NAMES = Object.keys(FORMS) as [FormName, ...FormName[]];

export function registerLookupTools(server: McpServer, dcm: DcmClient) {
  server.registerTool(
    "xbit_get_lookup",
    {
      title: "Get lookup list",
      description:
        "Fetch a DCM reference list to resolve ids and codes on other records: case types and permissions, evidence types, chain-of-custody intake/exchange/disposal types and reasons, expense types/departments/consumables/labor, memo types, exam results, forensic software, agency states, groups and roles. " +
        "Pagination (default 100 items) applies to case_types, coc_*, exam_results, forensic_software and groups; it is ignored for the other kinds, which return the full list.",
      inputSchema: {
        kind: z.enum(LOOKUP_KINDS),
        ...paginationShapeWith(LOOKUP_PAGE_SIZE),
      },
      annotations: READ_ONLY,
    },
    async ({ kind, ...page }) => {
      const { path, paginated } = LOOKUPS[kind];
      return toResult(() =>
        dcm.get(path, paginated ? paginationQuery(page) : {}),
      );
    },
  );

  server.registerTool(
    "xbit_get_form_schema",
    {
      title: "Get form schema",
      description:
        "Fetch the field definitions DCM uses for a case, evidence or chain-of-custody (intake/exchange/disposal) form, including custom fields. " +
        "The evidence form depends on the evidence type, so form=evidence requires evidenceTypeId (ids from xbit_get_lookup kind=evidence_types); evidenceTypeId is ignored for other forms.",
      inputSchema: {
        form: z.enum(FORM_NAMES),
        evidenceTypeId: idSchema
          .optional()
          .describe("Numeric evidence type id. Required when form=evidence."),
        onlyRequired: z
          .boolean()
          .optional()
          .describe("Return only required fields (only-required=true)."),
      },
      annotations: READ_ONLY,
    },
    async ({ form, evidenceTypeId, onlyRequired }) => {
      const query = { "only-required": onlyRequired };
      if (form !== "evidence") {
        return toResult(() => dcm.get(FORMS[form], query));
      }
      if (evidenceTypeId === undefined) {
        return errorResult(
          "form=evidence requires evidenceTypeId. Get evidence type ids from xbit_get_lookup with kind=evidence_types.",
        );
      }
      return toResult(
        () => dcm.get(`${FORMS.evidence}/${evidenceTypeId}`, query),
        {
          entity: "evidence type",
          ref: `id ${evidenceTypeId}`,
          overrides: {
            406: `Evidence type ${evidenceTypeId} does not support a form (406).`,
          },
        },
      );
    },
  );
}
