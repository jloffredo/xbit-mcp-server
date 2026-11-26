import { createPortalApiRouter } from "../../src/portal-api/index.js";
import {
  DCM_BASE_URL,
  jsonResponse,
  startApp,
  type DcmResponder,
  type StartAppOptions,
} from "../http/helpers.js";

export const ME_USER = {
  id: 42,
  username: "ana@example.org",
  email: "ana@example.org",
  first_name: "Ana",
  last_name: "Pérez",
  agency_id: 1,
  role_id: 2,
  active: true,
  is_active_directory: false,
};

/** The sandbox's /me shape (confirmed 2026-11-26, Task 1). */
export function meResponse(user: Record<string, unknown> = ME_USER): Response {
  return jsonResponse({ success: true, message: "OK", data: user });
}

export interface PortalResponse {
  status: number;
  headers: Headers;
  /** Parsed JSON, or the raw text when the body isn't JSON. */
  body: unknown;
}

/**
 * createHttpApp with the portal router mounted at /api, an in-memory vault,
 * a DCM stub and a fake clock. `/api/v1/me` answers with `setMe`'s responder
 * (default: ME_USER in the sandbox envelope); every other DCM path gets `{}`.
 */
export async function startPortal(overrides: StartAppOptions = {}) {
  let clock = 0;
  const now = () => clock;
  let me: DcmResponder = () => meResponse();

  const app = await startApp({
    now,
    dcmResponder: (request, signal) =>
      request.path === "/api/v1/me" ? me(request, signal) : jsonResponse({}),
    makeApiRouter: (ctx) =>
      createPortalApiRouter({
        vault: ctx.vault,
        dcm: { baseUrl: DCM_BASE_URL, timeoutMs: 200, fetch: ctx.dcmFetch },
        publicBaseUrl: ctx.publicBaseUrl,
        log: (line) => app.logs.push(line),
        now: ctx.now,
      }),
    ...overrides,
  });

  async function post(
    path: string,
    body: unknown,
    init: RequestInit = {},
  ): Promise<PortalResponse> {
    const res = await fetch(`${app.url}${path}`, {
      method: "POST",
      ...init,
      headers: { "content-type": "application/json", ...init.headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep the text
    }
    return { status: res.status, headers: res.headers, body: parsed };
  }

  return {
    ...app,
    post,
    setMe(responder: DcmResponder) {
      me = responder;
    },
    advance(ms: number) {
      clock += ms;
    },
  };
}
