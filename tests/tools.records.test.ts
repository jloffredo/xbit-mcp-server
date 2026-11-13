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

describe("memo and expense tools", () => {
  it.each([
    ["xbit_list_memos", {}, "/api/v1/memo?start=0&length=25"],
    [
      "xbit_list_memos",
      { start: 10, length: 10, sortDirection: "desc" },
      "/api/v1/memo?start=10&length=10&sort-direction=desc",
    ],
    ["xbit_list_memos", { caseId: 12 }, "/api/v1/memo/case/12"],
    [
      "xbit_list_memos",
      { caseId: 12, start: 10, length: 5 },
      "/api/v1/memo/case/12",
    ],
    ["xbit_get_memo", { id: 4 }, "/api/v1/memo/4"],
    ["xbit_list_expenses", {}, "/api/v1/expense?start=0&length=25"],
    ["xbit_list_expenses", { caseId: 12 }, "/api/v1/expense/case/12"],
    ["xbit_get_expense", { id: 9 }, "/api/v1/expense/9"],
  ])("%s %j requests %s", async (tool, args, expected) => {
    const { call, lastRequest } = await open(() => json([]));
    const result = await call(tool, args);
    expect(result.isError).toBe(false);
    expect(lastRequest()).toBe(expected);
  });

  it.each([
    ["xbit_list_memos", { caseId: "2026-CF-0142" }],
    ["xbit_list_expenses", { caseId: "2026-CF-0142" }],
    ["xbit_list_memos", { caseId: 1.5 }],
    ["xbit_get_memo", { id: "4" }],
    ["xbit_get_expense", { id: -1 }],
  ])("%s rejects %j", async (tool, args) => {
    const { call, requests } = await open();
    const result = await call(tool, args);
    expect(result.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["xbit_get_memo", { id: 4 }, "No memo with id 4 found (404)."],
    ["xbit_get_expense", { id: 9 }, "No expense with id 9 found (404)."],
    ["xbit_list_memos", { caseId: 12 }, "No case with case id 12 found (404)."],
    [
      "xbit_list_expenses",
      { caseId: 12 },
      "No case with case id 12 found (404).",
    ],
  ])("%s %j maps 404", async (tool, args, message) => {
    const { call } = await open(() => status(404));
    const result = await call(tool, args);
    expect(result.isError).toBe(true);
    expect(result.text).toBe(message);
  });

  it.each(["xbit_list_memos", "xbit_list_expenses"])(
    "%s explains caseId and case numbers",
    async (name) => {
      const { client } = await open();
      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === name);
      expect(tool?.description).toContain("xbit_find_case_by_number");
      expect(tool?.description).toMatch(/pagination.*ignored/i);
    },
  );
});
