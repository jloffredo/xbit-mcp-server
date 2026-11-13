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

const PAGE = "start=0&length=25";

describe("admin and inventory tools", () => {
  it.each([
    ["xbit_list_users", {}, `/api/v1/user?${PAGE}`],
    [
      "xbit_list_users",
      { roleId: 3, length: 5 },
      "/api/v1/user/by-role/3?start=0&length=5",
    ],
    ["xbit_get_user", { id: 7 }, "/api/v1/user/7"],
    ["xbit_list_agencies", {}, `/api/v1/agency?${PAGE}`],
    ["xbit_get_agency", { id: 2 }, "/api/v1/agency/2"],
    ["xbit_list_assets", { start: 25 }, "/api/v1/asset?start=25&length=25"],
    ["xbit_get_asset", { id: 11 }, "/api/v1/asset/11"],
    ["xbit_list_grants", {}, `/api/v1/grant?${PAGE}`],
    ["xbit_get_grant", { id: 5 }, "/api/v1/grant/5"],
    [
      "xbit_list_forensic_tools",
      { sortBy: "name" },
      `/api/v1/forensic-tool?${PAGE}&sort-by=name`,
    ],
    ["xbit_get_forensic_tool", { id: 8 }, "/api/v1/forensic-tool/8"],
    ["xbit_list_logs", {}, `/api/v1/log?${PAGE}`],
    [
      "xbit_list_logs",
      { method: "GET", url: "/api/v1/case", userId: "7" },
      `/api/v1/log?${PAGE}&method=GET&url=%2Fapi%2Fv1%2Fcase&user-id=7`,
    ],
  ])("%s %j requests %s", async (tool, args, expected) => {
    const { call, lastRequest } = await open(() => json([]));
    const result = await call(tool, args);
    expect(result.isError).toBe(false);
    expect(lastRequest()).toBe(expected);
  });

  it.each([
    ["xbit_get_user", { id: "7" }],
    ["xbit_list_users", { roleId: "admin" }],
    ["xbit_get_agency", { id: 0 }],
    ["xbit_get_asset", { id: 1.5 }],
    ["xbit_get_grant", { id: -2 }],
    ["xbit_get_forensic_tool", { id: "x" }],
  ])("%s rejects %j", async (tool, args) => {
    const { call, requests } = await open();
    const result = await call(tool, args);
    expect(result.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["xbit_get_user", "No user with id 4 found (404)."],
    ["xbit_get_agency", "No agency with id 4 found (404)."],
    ["xbit_get_asset", "No asset with id 4 found (404)."],
    ["xbit_get_grant", "No government grant with id 4 found (404)."],
    ["xbit_get_forensic_tool", "No forensic tool with id 4 found (404)."],
  ])("%s names the entity on 404", async (tool, message) => {
    const { call } = await open(() => status(404));
    const result = await call(tool, { id: 4 });
    expect(result.text).toBe(message);
  });
});
