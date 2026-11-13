import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DcmClient } from "../src/dcm-client.js";
import { createServer } from "../src/server.js";

export const BASE_URL = "https://dcm.example.org";
export const API_KEY = "test-api-key-xyz";

export interface RecordedRequest {
  method: string;
  url: URL;
}

/** Maps a request to a response; return undefined to fall back to `{}`. */
export type Responder = (request: RecordedRequest) => Response | undefined;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function status(code: number): Response {
  return new Response("", { status: code });
}

/** A fetch stand-in that records every request and answers via `responder`. */
export function createStubFetch(responder: Responder = () => undefined) {
  const requests: RecordedRequest[] = [];
  const stubFetch: typeof fetch = async (input, init) => {
    const request: RecordedRequest = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
    };
    requests.push(request);
    return responder(request) ?? json({});
  };
  return { fetch: stubFetch, requests };
}

/**
 * Connects a real MCP client to the server over an in-memory transport, with
 * a real DcmClient whose network calls go to a stub fetch.
 */
export async function connect(responder?: Responder) {
  const stub = createStubFetch(responder);
  const dcm = new DcmClient({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    timeoutMs: 1000,
    fetch: stub.fetch,
  });
  const server = createServer(dcm);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return {
      isError: result.isError === true,
      text: content.map((c) => c.text).join("\n"),
    };
  }

  /** Path + query of the most recent request, e.g. "/api/v1/case?start=0". */
  function lastRequest(): string {
    const last = stub.requests.at(-1);
    if (!last) throw new Error("no request was made");
    return `${last.url.pathname}${last.url.search}`;
  }

  return {
    client,
    call,
    requests: stub.requests,
    lastRequest,
    close: () => client.close(),
  };
}
