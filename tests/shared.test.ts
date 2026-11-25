import { describe, expect, it } from "vitest";
import { DcmHttpError, DcmNetworkError } from "../src/dcm-client.js";
import {
  MAX_TEXT_LENGTH,
  paginationQuery,
  toResult,
} from "../src/tools/shared.js";

function textOf(result: Awaited<ReturnType<typeof toResult>>): string {
  const [first] = result.content;
  if (first?.type !== "text") throw new Error("expected text content");
  return first.text;
}

const fail = (err: Error) => async () => {
  throw err;
};

describe("paginationQuery", () => {
  it("maps camelCase inputs to DCM query keys", () => {
    expect(
      paginationQuery({
        start: 20,
        length: 10,
        sortBy: "name",
        sortDirection: "desc",
      }),
    ).toEqual({
      start: 20,
      length: 10,
      "sort-by": "name",
      "sort-direction": "desc",
    });
  });
});

describe("toResult", () => {
  it("pretty-prints successful JSON", async () => {
    const result = await toResult(async () => ({ id: 1 }));
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toBe('{\n  "id": 1\n}');
  });

  it("truncates oversized output with a paging hint", async () => {
    const big = Array.from({ length: 5000 }, (_, i) => ({
      id: i,
      note: "x".repeat(50),
    }));
    const text = textOf(await toResult(async () => big));
    expect(text.length).toBeLessThan(MAX_TEXT_LENGTH + 300);
    expect(text).toContain("[Truncated:");
    expect(text).toContain("start");
    expect(text).toContain("length");
  });

  it.each([
    [401, "DCM rejected the API key (401). Check DCM_API_KEY."],
    [403, "Your DCM user lacks permission for this record (403)."],
  ])("maps HTTP %i", async (code, message) => {
    const result = await toResult(fail(new DcmHttpError(code, "/api/v1/x")));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(message);
  });

  it("uses the error's unauthorizedMessage for a 401 when present", async () => {
    const hint = "DCM rejected your stored API key (401). Register again.";
    const result = await toResult(
      fail(new DcmHttpError(401, "/api/v1/me", hint)),
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(hint);
  });

  it("lets a per-tool 401 override win over unauthorizedMessage", async () => {
    const result = await toResult(
      fail(new DcmHttpError(401, "/api/v1/me", "from client")),
      { overrides: { 401: "from tool" } },
    );
    expect(textOf(result)).toBe("from tool");
  });

  it("names the entity and reference on 404", async () => {
    const result = await toResult(
      fail(new DcmHttpError(404, "/api/v1/evidence/5")),
      { entity: "evidence item", ref: "id 5" },
    );
    expect(textOf(result)).toBe("No evidence item with id 5 found (404).");
  });

  it("falls back to the path on 404 without context", async () => {
    const result = await toResult(fail(new DcmHttpError(404, "/api/v1/x")));
    expect(textOf(result)).toBe("Nothing found at GET /api/v1/x (404).");
  });

  it("uses per-status overrides", async () => {
    const result = await toResult(
      fail(new DcmHttpError(406, "/api/v1/evidence/form/3")),
      { overrides: { 406: "Evidence type 3 does not support a form (406)." } },
    );
    expect(textOf(result)).toBe(
      "Evidence type 3 does not support a form (406).",
    );
  });

  it("reports other 4xx and 5xx with status and path", async () => {
    const r400 = textOf(
      await toResult(fail(new DcmHttpError(400, "/api/v1/x"))),
    );
    expect(r400).toContain("400");
    expect(r400).toContain("/api/v1/x");
    const r500 = textOf(
      await toResult(fail(new DcmHttpError(500, "/api/v1/y"))),
    );
    expect(r500).toContain("500");
    expect(r500).toContain("/api/v1/y");
  });

  it("reports network failures and timeouts", async () => {
    const down = textOf(
      await toResult(fail(new DcmNetworkError("/api/v1/me", false))),
    );
    expect(down).toContain("DCM_BASE_URL");
    const slow = textOf(
      await toResult(fail(new DcmNetworkError("/api/v1/me", true))),
    );
    expect(slow).toContain("timed out");
  });

  it("does not echo messages of unexpected errors", async () => {
    const result = await toResult(fail(new Error("boom secret detail")));
    expect(result.isError).toBe(true);
    expect(textOf(result)).not.toContain("secret");
  });
});
