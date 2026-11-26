import type { ErrorRequestHandler, RequestHandler, Response } from "express";
import { VaultIntegrityError, VaultUnavailableError } from "../vault/index.js";

// Every error response this module sends itself. Bodies are fixed strings
// with `"id": null`: nothing from the request or from an underlying error is
// ever written into them (SPEC-http-transport.md, "Request flow").
const RPC_ERRORS = {
  400: { code: -32700, message: "Parse error" },
  403: { code: -32000, message: "Forbidden" },
  404: { code: -32001, message: "Not found" },
  405: { code: -32000, message: "Method not allowed" },
  413: { code: -32000, message: "Request body too large" },
  415: { code: -32000, message: "Unsupported media type" },
  429: { code: -32000, message: "Too many requests" },
  500: { code: -32603, message: "Internal error" },
  503: { code: -32000, message: "Service unavailable" },
} as const;

export type RpcErrorStatus = keyof typeof RPC_ERRORS;

const BODIES = Object.fromEntries(
  Object.entries(RPC_ERRORS).map(([status, error]) => [
    status,
    JSON.stringify({ jsonrpc: "2.0", error, id: null }),
  ]),
) as Record<RpcErrorStatus, string>;

export function sendRpcError(
  res: Response,
  status: RpcErrorStatus,
  headers: Record<string, string> = {},
): void {
  res.status(status).set(headers).type("application/json").send(BODIES[status]);
}

/** H3's 404, also used for every path no route matches. */
export const notFound: RequestHandler = (_req, res) => sendRpcError(res, 404);

export const methodNotAllowed: RequestHandler = (_req, res) =>
  sendRpcError(res, 405, { Allow: "POST" });

/** An error already decided on: its status and any extra response headers. */
export class HttpError extends Error {
  override name = "HttpError";

  constructor(
    readonly status: RpcErrorStatus,
    readonly headers: Record<string, string> = {},
  ) {
    super(`HTTP ${status}`);
  }
}

/**
 * Maps anything thrown to a response. It looks only at the error's class or
 * body-parser's `type` field, never at `message`: Node's JSON.parse message
 * quotes the input, and driver errors carry SQL.
 */
export function toHttpError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof VaultUnavailableError) {
    return new HttpError(503, { "Retry-After": "5" });
  }
  switch (bodyParserType(err)) {
    case "entity.too.large":
      return new HttpError(413);
    case "entity.parse.failed":
      return new HttpError(400);
  }
  return new HttpError(500);
}

function bodyParserType(err: unknown): unknown {
  return typeof err === "object" && err !== null && "type" in err
    ? err.type
    : undefined;
}

/** The one log event for a vault integrity failure; shared with portal-api. */
export function logVaultIntegrityFailure(log: (line: string) => void): void {
  log(
    JSON.stringify({
      time: new Date().toISOString(),
      level: "error",
      event: "vault_integrity_failure",
    }),
  );
}

/** The app's last handler. Express's default one (which prints stacks and paths) never runs. */
export function errorHandler(log: (line: string) => void): ErrorRequestHandler {
  return (err: unknown, _req, res, _next) => {
    if (err instanceof VaultIntegrityError) logVaultIntegrityFailure(log);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const { status, headers } = toHttpError(err);
    sendRpcError(res, status, headers);
  };
}
