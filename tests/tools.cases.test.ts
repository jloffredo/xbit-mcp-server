import { afterEach, describe, expect, it } from "vitest";
import { API_KEY, connect, json, status } from "./helpers.js";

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

describe("xbit_whoami", () => {
  it("is listed as a read-only tool", async () => {
    const { client } = await open();
    const { tools } = await client.listTools();
    const whoami = tools.find((t) => t.name === "xbit_whoami");
    expect(whoami?.annotations?.readOnlyHint).toBe(true);
    expect(whoami?.description).toBeTruthy();
  });

  it("returns the current user from /api/v1/me", async () => {
    const me = { id: 7, name: "Ada Examiner" };
    const { call, lastRequest } = await open(() => json(me));
    const result = await call("xbit_whoami");
    expect(lastRequest()).toBe("/api/v1/me");
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toEqual(me);
  });

  it("maps 401 to an actionable error without leaking the key", async () => {
    const { call } = await open(() => status(401));
    const result = await call("xbit_whoami");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "DCM rejected the API key (401). Check DCM_API_KEY.",
    );
    expect(result.text).not.toContain(API_KEY);
  });

  it("reports server errors with status and path", async () => {
    const { call } = await open(() => status(503));
    const result = await call("xbit_whoami");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("503");
    expect(result.text).toContain("/api/v1/me");
  });
});
