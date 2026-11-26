import type { ErrorRequestHandler, RequestHandler, Response } from "express";
import { logVaultIntegrityFailure } from "../http/errors.js";
import { setApiLogFields } from "../http/request-log.js";
import { VaultIntegrityError, VaultUnavailableError } from "../vault/index.js";

/**
 * SPEC-portal-api "Errors", word for word. A message never contains anything
 * the client sent, and portal-ui depends on these codes and statuses.
 */
export const PORTAL_ERRORS = {
  malformed_json: { status: 400, message: "Request body is not valid JSON." },
  invalid_request: {
    status: 400,
    message:
      "Send a JSON object with one field, apiKey, holding your DCM API key.",
  },
  key_rejected: {
    status: 401,
    message:
      "DCM did not accept this API key. Check that you copied your current key.",
  },
  account_inactive: { status: 403, message: "This DCM account is inactive." },
  not_registered: {
    status: 404,
    message: "There is no registration for this DCM user.",
  },
  not_found: { status: 404, message: "Not found." },
  method_not_allowed: { status: 405, message: "Use POST." },
  body_too_large: { status: 413, message: "Request body is too large." },
  unsupported_media: {
    status: 415,
    message: "Send Content-Type: application/json.",
  },
  rate_limited: { status: 429, message: "Too many requests. Try again later." },
  internal: { status: 500, message: "Something went wrong." },
  dcm_unavailable: {
    status: 502,
    message: "Could not check the key with DCM. Try again later.",
  },
  vault_unavailable: {
    status: 503,
    message: "The service is temporarily unavailable. Try again later.",
  },
} as const satisfies Record<string, { status: number; message: string }>;

export type PortalErrorCode = keyof typeof PORTAL_ERRORS;

const BODIES = Object.fromEntries(
  Object.entries(PORTAL_ERRORS).map(([code, { message }]) => [
    code,
    JSON.stringify({ error: { code, message } }),
  ]),
) as Record<PortalErrorCode, string>;

/**
 * A failure with a fixed code. The message is the code itself and never
 * carries anything the client sent; the response text comes from the table.
 */
export class PortalError extends Error {
  override name = "PortalError";

  constructor(readonly code: PortalErrorCode) {
    super(code);
  }
}

export function sendPortalError(
  res: Response,
  code: PortalErrorCode,
  headers: Record<string, string> = {},
): void {
  setApiLogFields(res, { apiOutcome: code });
  res
    .status(PORTAL_ERRORS[code].status)
    .set(headers)
    .type("application/json")
    .send(BODIES[code]);
}

export function sendOk(res: Response, status: 200 | 201, body: object): void {
  setApiLogFields(res, { apiOutcome: "ok" });
  res.status(status).json(body);
}

/**
 * Any method but POST on the four paths, OPTIONS included: a cross-origin
 * JSON preflight always fails (P11).
 */
export const apiMethodNotAllowed: RequestHandler = (_req, res) =>
  sendPortalError(res, "method_not_allowed", { Allow: "POST" });

/** The router's own 404, so `/api/*` never gets the JSON-RPC one. */
export const apiNotFound: RequestHandler = (_req, res) =>
  sendPortalError(res, "not_found");

/**
 * The router's last handler. It maps by error class or body-parser's `type`
 * only, never `message` (Node's JSON.parse message quotes the input).
 */
export function portalErrorHandler(
  log: (line: string) => void,
): ErrorRequestHandler {
  return (err: unknown, _req, res, _next) => {
    if (err instanceof VaultIntegrityError) logVaultIntegrityFailure(log);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof VaultUnavailableError) {
      sendPortalError(res, "vault_unavailable", { "Retry-After": "5" });
      return;
    }
    sendPortalError(res, toCode(err));
  };
}

function toCode(err: unknown): PortalErrorCode {
  if (err instanceof PortalError) return err.code;
  const type =
    typeof err === "object" && err !== null && "type" in err
      ? err.type
      : undefined;
  switch (type) {
    case "entity.too.large":
      return "body_too_large";
    case "entity.parse.failed":
      return "malformed_json";
    case "charset.unsupported":
    case "encoding.unsupported":
      return "unsupported_media";
  }
  return "internal";
}
