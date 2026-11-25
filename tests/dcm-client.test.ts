import { describe, expect, it, vi } from "vitest";
import { DcmClient, DcmHttpError, DcmNetworkError } from "../src/dcm-client.js";

const SECRET = "super-secret-key-123";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeClient(fetchImpl: typeof fetch, timeoutMs = 1000) {
  return new DcmClient({
    baseUrl: "https://dcm.example.org",
    apiKey: SECRET,
    timeoutMs,
    fetch: fetchImpl,
  });
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof Error) return err;
    throw err;
  }
  throw new Error("expected promise to reject");
}

describe("DcmClient.get", () => {
  it("sends a GET with the api-key header and plain query keys", async () => {
    const fetchMock = vi.fn(async () => jsonResponse([{ id: 1 }]));
    const client = makeClient(fetchMock);

    const result = await client.get("/api/v1/case", {
      start: 0,
      length: 10,
      "sort-by": "id",
      "sort-direction": "asc",
    });

    expect(result).toEqual([{ id: 1 }]);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "https://dcm.example.org/api/v1/case?start=0&length=10&sort-by=id&sort-direction=asc",
    );
    expect(init.method).toBe("GET");
    const headers = new Headers(init.headers);
    expect(headers.get("api-key")).toBe(SECRET);
    expect(headers.get("accept")).toBe("application/json");
  });

  it("drops undefined query values and serializes booleans", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}));
    await makeClient(fetchMock).get("/api/v1/evidence/5", {
      "full-response": true,
      "only-required": false,
      missing: undefined,
    });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe(
      "https://dcm.example.org/api/v1/evidence/5?full-response=true&only-required=false",
    );
  });

  it("omits the query string when there are no params", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}));
    await makeClient(fetchMock).get("/api/v1/me", { a: undefined });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe("https://dcm.example.org/api/v1/me");
  });

  it("returns null for an empty 200 body", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    expect(await makeClient(fetchMock).get("/api/v1/role")).toBeNull();
  });

  it("returns raw text when the body is not JSON", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    expect(await makeClient(fetchMock).get("/api/v1/log")).toBe("ok");
  });

  it.each([401, 403, 404, 406, 500, 503])(
    "throws DcmHttpError for HTTP %i",
    async (status) => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({ error: `echo ${SECRET}` }, status),
      );
      const err = await rejection(makeClient(fetchMock).get("/api/v1/case/9"));
      expect(err).toBeInstanceOf(DcmHttpError);
      expect((err as DcmHttpError).status).toBe(status);
      expect((err as DcmHttpError).path).toBe("/api/v1/case/9");
      expect(err.message).not.toContain(SECRET);
      expect(String(err)).not.toContain(SECRET);
    },
  );

  it("attaches the configured unauthorizedMessage to a 401 only", async () => {
    const hint = "Register your current key at https://mcp.example.org.";
    const client = (status: number) =>
      new DcmClient({
        baseUrl: "https://dcm.example.org",
        apiKey: SECRET,
        timeoutMs: 1000,
        unauthorizedMessage: hint,
        fetch: vi.fn(async () => jsonResponse({}, status)),
      });
    const e401 = await rejection(client(401).get("/api/v1/me"));
    expect((e401 as DcmHttpError).unauthorizedMessage).toBe(hint);
    const e403 = await rejection(client(403).get("/api/v1/me"));
    expect((e403 as DcmHttpError).unauthorizedMessage).toBeUndefined();
  });

  it("leaves unauthorizedMessage unset when not configured", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}, 401));
    const err = await rejection(makeClient(fetchMock).get("/api/v1/me"));
    expect((err as DcmHttpError).unauthorizedMessage).toBeUndefined();
  });

  it("throws DcmNetworkError when fetch fails", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError(`fetch failed for key ${SECRET}`);
    });
    const err = await rejection(makeClient(fetchMock).get("/api/v1/me"));
    expect(err).toBeInstanceOf(DcmNetworkError);
    expect((err as DcmNetworkError).path).toBe("/api/v1/me");
    expect((err as DcmNetworkError).timedOut).toBe(false);
    expect(err.message).not.toContain(SECRET);
  });

  it("aborts and throws DcmNetworkError on timeout", async () => {
    const fetchMock = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const err = await rejection(makeClient(fetchMock, 20).get("/api/v1/me"));
    expect(err).toBeInstanceOf(DcmNetworkError);
    expect((err as DcmNetworkError).timedOut).toBe(true);
  });

  it("exposes no method other than get", () => {
    const methods = Object.getOwnPropertyNames(DcmClient.prototype).filter(
      (name) => name !== "constructor",
    );
    expect(methods).toEqual(["get"]);
  });
});
