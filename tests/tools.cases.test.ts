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

describe("xbit_list_cases", () => {
  it("requests the first page with default pagination", async () => {
    const { call, lastRequest } = await open(() => json([{ id: 1 }]));
    const result = await call("xbit_list_cases");
    expect(result.isError).toBe(false);
    expect(lastRequest()).toBe("/api/v1/case?start=0&length=25");
  });

  it("passes pagination, sort and fullResponse through", async () => {
    const { call, lastRequest } = await open();
    await call("xbit_list_cases", {
      start: 50,
      length: 10,
      sortBy: "created",
      sortDirection: "desc",
      fullResponse: true,
    });
    expect(lastRequest()).toBe(
      "/api/v1/case?start=50&length=10&sort-by=created&sort-direction=desc&full-response=true",
    );
  });

  it.each([{ length: 0 }, { length: 101 }, { start: -1 }])(
    "rejects out-of-range pagination %j",
    async (args) => {
      const { call, requests } = await open();
      const result = await call("xbit_list_cases", args);
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    },
  );
});

describe("xbit_get_case", () => {
  it("fetches a case by integer case id", async () => {
    const { call, lastRequest } = await open(() => json({ id: 42 }));
    const result = await call("xbit_get_case", { caseId: 42 });
    expect(lastRequest()).toBe("/api/v1/case/42");
    expect(JSON.parse(result.text)).toEqual({ id: 42 });
  });

  it("sends full-response when asked", async () => {
    const { call, lastRequest } = await open();
    await call("xbit_get_case", { caseId: 42, fullResponse: true });
    expect(lastRequest()).toBe("/api/v1/case/42?full-response=true");
  });

  it.each(["2026-CF-0142", 1.5, 0, -3])(
    "rejects a non-integer or non-positive caseId %j",
    async (caseId) => {
      const { call, requests } = await open();
      const result = await call("xbit_get_case", { caseId });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    },
  );

  it("maps 404 to a message naming the case id", async () => {
    const { call } = await open(() => status(404));
    const result = await call("xbit_get_case", { caseId: 99 });
    expect(result.isError).toBe(true);
    expect(result.text).toBe("No case with case id 99 found (404).");
  });

  it("maps 403 to the permission message", async () => {
    const { call } = await open(() => status(403));
    const result = await call("xbit_get_case", { caseId: 5 });
    expect(result.text).toBe(
      "Your DCM user lacks permission for this record (403).",
    );
  });

  it("tells the LLM how to resolve a case number", async () => {
    const { client } = await open();
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "xbit_get_case");
    expect(tool?.description).toContain("xbit_find_case_by_number");
  });
});

describe("xbit_find_case_by_number", () => {
  it("URL-encodes the case number into the path", async () => {
    const { call, requests } = await open(() => json({ id: 7 }));
    const result = await call("xbit_find_case_by_number", {
      caseNumber: "2026/01-A#7",
    });
    expect(result.isError).toBe(false);
    expect(requests[0]?.url.href).toBe(
      "https://dcm.example.org/api/v1/case/by-case-number/2026%2F01-A%237",
    );
  });

  it("accepts letters, numbers and symbols", async () => {
    const { call, requests } = await open();
    await call("xbit_find_case_by_number", { caseNumber: "2026-CF-0142" });
    expect(requests[0]?.url.pathname).toBe(
      "/api/v1/case/by-case-number/2026-CF-0142",
    );
  });

  it.each(["", "   "])(
    "rejects an empty case number %j",
    async (caseNumber) => {
      const { call, requests } = await open();
      const result = await call("xbit_find_case_by_number", { caseNumber });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    },
  );

  it("maps 404 to a message naming the case number", async () => {
    const { call } = await open(() => status(404));
    const result = await call("xbit_find_case_by_number", {
      caseNumber: "2026-CF-0142",
    });
    expect(result.text).toBe(
      'No case with case number "2026-CF-0142" found (404).',
    );
  });
});
