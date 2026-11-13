import { afterEach, describe, expect, it } from "vitest";
import { connect, json, status } from "./helpers.js";

type Connection = Awaited<ReturnType<typeof connect>>;
let conn: Connection | undefined;

async function open(...args: Parameters<typeof connect>) {
  conn = await connect(...args);
  return conn;
}

afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

const PAGE = "?start=0&length=100";

describe("xbit_get_lookup", () => {
  it.each([
    ["agency_states", "/api/v1/agency/state"],
    ["case_types", `/api/v1/case/type${PAGE}`],
    ["case_permissions", "/api/v1/case/permission"],
    ["evidence_types", "/api/v1/evidence/type"],
    ["coc_intake_reasons", `/api/v1/chain-of-custody/intake/reason${PAGE}`],
    ["coc_intake_types", `/api/v1/chain-of-custody/intake/type${PAGE}`],
    ["coc_exchange_reasons", `/api/v1/chain-of-custody/exchange/reason${PAGE}`],
    ["coc_exchange_types", `/api/v1/chain-of-custody/exchange/type${PAGE}`],
    ["coc_disposal_reasons", `/api/v1/chain-of-custody/disposal/reason${PAGE}`],
    ["coc_disposal_types", `/api/v1/chain-of-custody/disposal/type${PAGE}`],
    ["expense_types", "/api/v1/expense/type"],
    ["expense_departments", "/api/v1/expense/department"],
    ["expense_consumables", "/api/v1/expense/consumable"],
    ["expense_labors", "/api/v1/expense/labor"],
    ["memo_types", "/api/v1/memo/type"],
    ["exam_results", `/api/v1/forensic-tool/exam-result${PAGE}`],
    ["forensic_software", `/api/v1/forensic-tool/forensic-software${PAGE}`],
    ["groups", `/api/v1/group${PAGE}`],
    ["roles", "/api/v1/role"],
  ])("kind=%s requests %s", async (kind, expected) => {
    const { call, lastRequest } = await open(() => json([]));
    const result = await call("xbit_get_lookup", { kind });
    expect(result.isError).toBe(false);
    expect(lastRequest()).toBe(expected);
  });

  it("passes pagination to paginated kinds", async () => {
    const { call, lastRequest } = await open();
    await call("xbit_get_lookup", { kind: "groups", start: 100, length: 50 });
    expect(lastRequest()).toBe("/api/v1/group?start=100&length=50");
  });

  it("ignores pagination for non-paginated kinds", async () => {
    const { call, lastRequest } = await open();
    await call("xbit_get_lookup", { kind: "roles", start: 100, length: 50 });
    expect(lastRequest()).toBe("/api/v1/role");
  });

  it("rejects an unknown kind", async () => {
    const { call, requests } = await open();
    const result = await call("xbit_get_lookup", { kind: "case" });
    expect(result.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });
});

describe("xbit_get_form_schema", () => {
  it.each([
    [{ form: "case" }, "/api/v1/case/form"],
    [
      { form: "case", onlyRequired: true },
      "/api/v1/case/form?only-required=true",
    ],
    [{ form: "evidence", evidenceTypeId: 4 }, "/api/v1/evidence/form/4"],
    [
      { form: "evidence", evidenceTypeId: 4, onlyRequired: false },
      "/api/v1/evidence/form/4?only-required=false",
    ],
    [{ form: "coc_intake" }, "/api/v1/chain-of-custody/intake/form"],
    [{ form: "coc_exchange" }, "/api/v1/chain-of-custody/exchange/form"],
    [{ form: "coc_disposal" }, "/api/v1/chain-of-custody/disposal/form"],
    [{ form: "case", evidenceTypeId: 4 }, "/api/v1/case/form"],
  ])("%j requests %s", async (args, expected) => {
    const { call, lastRequest } = await open(() => json({ fields: [] }));
    const result = await call("xbit_get_form_schema", args);
    expect(result.isError).toBe(false);
    expect(lastRequest()).toBe(expected);
  });

  it("requires evidenceTypeId for the evidence form", async () => {
    const { call, requests } = await open();
    const result = await call("xbit_get_form_schema", { form: "evidence" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("evidenceTypeId");
    expect(result.text).toContain("evidence_types");
    expect(requests).toHaveLength(0);
  });

  it("maps 406 to the unsupported-form message", async () => {
    const { call } = await open(() => status(406));
    const result = await call("xbit_get_form_schema", {
      form: "evidence",
      evidenceTypeId: 9,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toBe("Evidence type 9 does not support a form (406).");
  });

  it("maps 404 on the evidence form to the evidence type", async () => {
    const { call } = await open(() => status(404));
    const result = await call("xbit_get_form_schema", {
      form: "evidence",
      evidenceTypeId: 9,
    });
    expect(result.text).toBe("No evidence type with id 9 found (404).");
  });

  it("rejects an unknown form", async () => {
    const { call, requests } = await open();
    const result = await call("xbit_get_form_schema", { form: "memo" });
    expect(result.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });
});
