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

describe("evidence and chain-of-custody tools", () => {
  it.each([
    ["xbit_list_evidence", {}, "/api/v1/evidence?start=0&length=25"],
    [
      "xbit_list_evidence",
      { start: 25, length: 5, fullResponse: true },
      "/api/v1/evidence?start=25&length=5&full-response=true",
    ],
    ["xbit_get_evidence", { id: 88 }, "/api/v1/evidence/88"],
    [
      "xbit_get_evidence",
      { id: 88, fullResponse: false },
      "/api/v1/evidence/88?full-response=false",
    ],
    [
      "xbit_list_chain_of_custody",
      { sortBy: "date", sortDirection: "asc" },
      "/api/v1/chain-of-custody?start=0&length=25&sort-by=date&sort-direction=asc",
    ],
    ["xbit_get_chain_of_custody", { id: 3 }, "/api/v1/chain-of-custody/3"],
  ])("%s %j requests %s", async (tool, args, expected) => {
    const { call, lastRequest } = await open(() => json({ ok: true }));
    const result = await call(tool, args);
    expect(result.isError).toBe(false);
    expect(lastRequest()).toBe(expected);
  });

  it.each([
    ["xbit_get_evidence", "88a"],
    ["xbit_get_evidence", 2.5],
    ["xbit_get_chain_of_custody", "3"],
    ["xbit_get_chain_of_custody", 0],
  ])("%s rejects id %j", async (tool, id) => {
    const { call, requests } = await open();
    const result = await call(tool, { id });
    expect(result.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["xbit_get_evidence", "No evidence item with id 88 found (404)."],
    [
      "xbit_get_chain_of_custody",
      "No chain-of-custody record with id 88 found (404).",
    ],
  ])("%s names the entity on 404", async (tool, message) => {
    const { call } = await open(() => status(404));
    const result = await call(tool, { id: 88 });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(message);
  });
});
