/**
 * The only module that calls fetch (SPEC-portal-ui "API client"). It never
 * throws, never keeps the key, and returns only fields the portal-api
 * contract defines: no message, status text or exception reaches a caller.
 */

export type Action = "register" | "status" | "reissue" | "revoke";

const PATHS: Record<Action, string> = {
  register: "/api/v1/registration",
  status: "/api/v1/registration/status",
  reissue: "/api/v1/registration/reissue",
  revoke: "/api/v1/registration/revoke",
};

/** SPEC-portal-api "Errors", in table order. */
export const API_ERROR_CODES = [
  "malformed_json",
  "invalid_request",
  "key_rejected",
  "account_inactive",
  "not_registered",
  "not_found",
  "method_not_allowed",
  "body_too_large",
  "unsupported_media",
  "rate_limited",
  "internal",
  "dcm_unavailable",
  "vault_unavailable",
] as const;

/** The UI's own codes, for responses with no code it knows (U9). */
export const UI_ONLY_ERROR_CODES = [
  "blocked",
  "server_error",
  "network",
  "unexpected_response",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];
export type UiErrorCode = ApiErrorCode | (typeof UI_ONLY_ERROR_CODES)[number];

export interface Account {
  dcmUserId: number;
  username: string;
}

export interface Timestamps {
  createdAt: string;
  keyUpdatedAt: string;
  tokenIssuedAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

export type RegistrationResult =
  | (Account & { kind: "created" | "reissued"; mcpUrl: string })
  | (Account & { kind: "updated" | "revoked" })
  | (Account & { kind: "status"; registered: false })
  | (Account & { kind: "status"; registered: true; timestamps: Timestamps });

export type ApiResult =
  | { ok: true; body: RegistrationResult }
  | { ok: false; error: UiErrorCode; retryAfterSec?: number };

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export async function callApi(
  action: Action,
  apiKey: string,
  fetchFn: FetchFn = (url, init) => fetch(url, init),
): Promise<ApiResult> {
  let res: Response;
  try {
    res = await fetchFn(PATHS[action], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey }),
      credentials: "same-origin",
      cache: "no-store",
      // A redirect would resend the key; treat it as a failure instead.
      redirect: "error",
    });
  } catch {
    return { ok: false, error: "network" };
  }

  const body = await readJson(res);
  if (res.ok) {
    const parsed = parseSuccess(action, res.status, body);
    return parsed
      ? { ok: true, body: parsed }
      : { ok: false, error: "unexpected_response" };
  }

  const error = errorCode(body) ?? statusFallback(res.status);
  const retryAfterSec = parseRetryAfter(res.headers.get("Retry-After"));
  return retryAfterSec === undefined
    ? { ok: false, error }
    : { ok: false, error, retryAfterSec };
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return JSON.parse(await res.text()) as unknown;
  } catch {
    return undefined;
  }
}

const KNOWN_API_CODES: ReadonlySet<string> = new Set(API_ERROR_CODES);

function errorCode(body: unknown): ApiErrorCode | undefined {
  if (!isObject(body) || !isObject(body.error)) return undefined;
  const code = body.error.code;
  return typeof code === "string" && KNOWN_API_CODES.has(code)
    ? (code as ApiErrorCode)
    : undefined;
}

function statusFallback(status: number): UiErrorCode {
  if (status === 403) return "blocked";
  if (status === 429) return "rate_limited";
  if (status === 502 || status === 503 || status === 504) return "server_error";
  return "unexpected_response";
}

/** Whole seconds only; an HTTP date or anything else gives no wait. */
function parseRetryAfter(value: string | null): number | undefined {
  return value !== null && /^\d{1,9}$/.test(value.trim())
    ? Number(value.trim())
    : undefined;
}

function parseSuccess(
  action: Action,
  status: number,
  body: unknown,
): RegistrationResult | undefined {
  if (!isObject(body)) return undefined;
  const account = parseAccount(body);
  if (!account) return undefined;

  switch (action) {
    case "register":
      if (status === 201 && body.status === "created") {
        const mcpUrl = parseMcpUrl(body.mcpUrl);
        return mcpUrl ? { kind: "created", ...account, mcpUrl } : undefined;
      }
      return status === 200 && body.status === "updated"
        ? { kind: "updated", ...account }
        : undefined;
    case "reissue": {
      const mcpUrl = parseMcpUrl(body.mcpUrl);
      return status === 200 && body.status === "reissued" && mcpUrl
        ? { kind: "reissued", ...account, mcpUrl }
        : undefined;
    }
    case "revoke":
      return status === 200 && body.status === "revoked"
        ? { kind: "revoked", ...account }
        : undefined;
    case "status": {
      if (status !== 200) return undefined;
      if (body.registered === false) {
        return { kind: "status", ...account, registered: false };
      }
      const timestamps = parseTimestamps(body);
      return body.registered === true && timestamps
        ? { kind: "status", ...account, registered: true, timestamps }
        : undefined;
    }
  }
}

function parseAccount(body: Record<string, unknown>): Account | undefined {
  const { dcmUserId, username } = body;
  return Number.isSafeInteger(dcmUserId) &&
    typeof username === "string" &&
    username !== ""
    ? { dcmUserId: dcmUserId as number, username }
    : undefined;
}

function parseMcpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  const { protocol } = new URL(value);
  return protocol === "https:" || protocol === "http:" ? value : undefined;
}

function parseTimestamps(
  body: Record<string, unknown>,
): Timestamps | undefined {
  const { createdAt, keyUpdatedAt, tokenIssuedAt, lastUsedAt, expiresAt } =
    body;
  if (
    !isDate(createdAt) ||
    !isDate(keyUpdatedAt) ||
    !isDate(tokenIssuedAt) ||
    !isDate(expiresAt) ||
    !(lastUsedAt === null || isDate(lastUsedAt))
  ) {
    return undefined;
  }
  return { createdAt, keyUpdatedAt, tokenIssuedAt, lastUsedAt, expiresAt };
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
