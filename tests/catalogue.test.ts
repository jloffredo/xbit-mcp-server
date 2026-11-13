import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FORMS, LOOKUPS } from "../src/tools/lookups.js";
import { DCM_GET_OPERATIONS } from "./fixtures/dcm-get-operations.js";
import { connect, json, type RecordedRequest } from "./helpers.js";

/** The 25 tools from SPEC.md "Tool Catalogue". */
const EXPECTED_TOOLS = [
  "xbit_whoami",
  "xbit_list_cases",
  "xbit_get_case",
  "xbit_find_case_by_number",
  "xbit_list_evidence",
  "xbit_get_evidence",
  "xbit_list_chain_of_custody",
  "xbit_get_chain_of_custody",
  "xbit_list_memos",
  "xbit_get_memo",
  "xbit_list_expenses",
  "xbit_get_expense",
  "xbit_list_forensic_tools",
  "xbit_get_forensic_tool",
  "xbit_list_assets",
  "xbit_get_asset",
  "xbit_list_grants",
  "xbit_get_grant",
  "xbit_list_agencies",
  "xbit_get_agency",
  "xbit_list_users",
  "xbit_get_user",
  "xbit_list_logs",
  "xbit_get_lookup",
  "xbit_get_form_schema",
];

/** One valid call per tool mode; together they should hit every GET op. */
const SWEEP: Array<[string, Record<string, unknown>]> = [
  ["xbit_whoami", {}],
  ["xbit_list_cases", { fullResponse: true }],
  ["xbit_get_case", { caseId: 1 }],
  ["xbit_find_case_by_number", { caseNumber: "2026-CF-0142" }],
  ["xbit_list_evidence", {}],
  ["xbit_get_evidence", { id: 1 }],
  ["xbit_list_chain_of_custody", {}],
  ["xbit_get_chain_of_custody", { id: 1 }],
  ["xbit_list_memos", {}],
  ["xbit_list_memos", { caseId: 1 }],
  ["xbit_get_memo", { id: 1 }],
  ["xbit_list_expenses", {}],
  ["xbit_list_expenses", { caseId: 1 }],
  ["xbit_get_expense", { id: 1 }],
  ["xbit_list_forensic_tools", {}],
  ["xbit_get_forensic_tool", { id: 1 }],
  ["xbit_list_assets", {}],
  ["xbit_get_asset", { id: 1 }],
  ["xbit_list_grants", {}],
  ["xbit_get_grant", { id: 1 }],
  ["xbit_list_agencies", {}],
  ["xbit_get_agency", { id: 1 }],
  ["xbit_list_users", {}],
  ["xbit_list_users", { roleId: 1 }],
  ["xbit_get_user", { id: 1 }],
  ["xbit_list_logs", { method: "GET" }],
  ...Object.keys(LOOKUPS).map(
    (kind) =>
      ["xbit_get_lookup", { kind }] as [string, Record<string, unknown>],
  ),
  ...Object.keys(FORMS).map(
    (form) =>
      ["xbit_get_form_schema", { form, evidenceTypeId: 1 }] as [
        string,
        Record<string, unknown>,
      ],
  ),
];

/**
 * Turns an OpenAPI path template into a matcher. Numeric ids match digits
 * only so `/case/{id}` cannot swallow literal siblings like `/case/type`.
 */
function matcher(template: string): RegExp {
  const pattern = template
    .replace(/\{id\}/g, "\\d+")
    .replace(/\{[^}]+\}/g, "[^/]+");
  return new RegExp(`^${pattern}$`);
}

const OPERATIONS = DCM_GET_OPERATIONS.map((op) => ({
  ...op,
  regex: matcher(op.path),
}));

function operationsFor(request: RecordedRequest) {
  return OPERATIONS.filter((op) => op.regex.test(request.url.pathname));
}

describe("tool catalogue", () => {
  let conn: Awaited<ReturnType<typeof connect>>;
  const results: Array<{ tool: string; isError: boolean; text: string }> = [];

  beforeAll(async () => {
    conn = await connect(() => json({ ok: true }));
    for (const [tool, args] of SWEEP) {
      results.push({ tool, ...(await conn.call(tool, args)) });
    }
  });

  afterAll(async () => {
    await conn.close();
  });

  it("lists exactly the 25 catalogued tools", async () => {
    const { tools } = await conn.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
  });

  it("marks every tool read-only and non-destructive, with a description", async () => {
    const { tools } = await conn.client.listTools();
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      expect(tool.annotations?.destructiveHint, tool.name).toBe(false);
      expect(tool.description?.trim(), tool.name).toBeTruthy();
    }
  });

  it("sweeps every tool and every call succeeds", () => {
    expect(new Set(SWEEP.map(([tool]) => tool))).toEqual(
      new Set(EXPECTED_TOOLS),
    );
    for (const result of results) {
      expect(result.isError, `${result.tool}: ${result.text}`).toBe(false);
    }
  });

  it("only ever issues GET requests", () => {
    expect(conn.requests.length).toBeGreaterThanOrEqual(SWEEP.length);
    expect(new Set(conn.requests.map((r) => r.method))).toEqual(
      new Set(["GET"]),
    );
  });

  it("maps every request to exactly one documented GET operation", () => {
    for (const request of conn.requests) {
      const matches = operationsFor(request).map((op) => op.operationId);
      expect(matches, request.url.pathname).toHaveLength(1);
    }
  });

  it("reaches all 50 GET operations", () => {
    const reached = new Set(
      conn.requests.flatMap((r) =>
        operationsFor(r).map((op) => op.operationId),
      ),
    );
    const missing = DCM_GET_OPERATIONS.map((op) => op.operationId).filter(
      (id) => !reached.has(id),
    );
    expect(DCM_GET_OPERATIONS).toHaveLength(50);
    expect(missing).toEqual([]);
  });
});

describe("response truncation", () => {
  it("truncates an oversized list response with a paging hint", async () => {
    const huge = Array.from({ length: 20_000 }, (_, id) => ({
      id,
      title: "evidence item ".repeat(5),
    }));
    const conn = await connect(() => json(huge));
    try {
      const result = await conn.call("xbit_list_evidence", { length: 100 });
      expect(result.isError).toBe(false);
      expect(result.text).toContain("[Truncated:");
      expect(result.text.length).toBeLessThan(101_000);
    } finally {
      await conn.close();
    }
  });
});
