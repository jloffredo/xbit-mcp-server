import type { RequestHandler, Response } from "express";

/** The client IP as Express derives it under `trust proxy`. */
export function clientIp(req: { ip?: string | undefined }): string {
  return req.ip ?? "unknown";
}

/** Set by the MCP route once a token has resolved (H13). */
export interface McpLogFields {
  dcmUserId: number;
  rpcMethod: string;
  tool?: string;
}

/**
 * Set by portal-api (SPEC-portal-api P12): the error code or "ok", and the
 * user once the key is verified. Never the key, the token or the username.
 */
export interface ApiLogFields {
  dcmUserId?: number;
  apiOutcome?: string;
}

export type ResolvedLogFields = McpLogFields | ApiLogFields;

// JSON-RPC methods are client-controlled text. Only names on this list are
// logged as themselves; anything else (a pasted token, say) becomes "other".
const KNOWN_RPC_METHODS = new Set([
  "initialize",
  "ping",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "prompts/list",
  "prompts/get",
  "completion/complete",
  "logging/setLevel",
  "notifications/initialized",
  "notifications/cancelled",
  "notifications/progress",
  "notifications/roots/list_changed",
]);
const TOOL_NAME = /^xbit_[a-z_]{1,60}$/;

/** What a JSON-RPC body asked for, reduced to fixed or catalogue names. */
export function rpcSummary(body: unknown): Omit<McpLogFields, "dcmUserId"> {
  if (Array.isArray(body)) return { rpcMethod: "batch" };
  if (typeof body !== "object" || body === null) return { rpcMethod: "other" };
  const { method, params } = body as { method?: unknown; params?: unknown };
  if (typeof method !== "string" || !KNOWN_RPC_METHODS.has(method)) {
    return { rpcMethod: "other" };
  }
  if (method !== "tools/call") return { rpcMethod: method };
  const name = (params as { name?: unknown } | undefined)?.name;
  return {
    rpcMethod: method,
    tool: typeof name === "string" && TOOL_NAME.test(name) ? name : "other",
  };
}

/** portal-api's endpoints, logged as themselves on an exact match (P12). */
const PORTAL_ROUTES = new Set([
  "/api/v1/registration",
  "/api/v1/registration/status",
  "/api/v1/registration/reissue",
  "/api/v1/registration/revoke",
]);

/**
 * The route template for a path. It returns only constant strings, so no
 * part of the real path (which may hold a token) can reach a log line.
 */
export function routeTemplate(path: string): string {
  if (/^\/mcp\/[^/]+\/?$/.test(path)) return "/mcp/:token";
  if (/^\/mcp(\/|$)/.test(path)) return "/mcp/*";
  if (PORTAL_ROUTES.has(path)) return path;
  // Case-insensitive like Express's `/api` mount, which routes `/API/...` to
  // the portal router too.
  if (/^\/api(\/|$)/i.test(path)) return "/api/*";
  if (path === "/healthz" || path === "/readyz") return path;
  return "*";
}

export function setResolvedLogFields(
  res: Response,
  fields: McpLogFields,
): void {
  res.locals.resolvedLogFields = fields;
}

/** portal-api's fields, merged into what is already set for this request. */
export function setApiLogFields(res: Response, patch: ApiLogFields): void {
  res.locals.resolvedLogFields = {
    ...(res.locals.resolvedLogFields as ApiLogFields | undefined),
    ...patch,
  };
}

/** H13: one JSON line per request, written when the response finishes or closes. */
export function requestLog(log: (line: string) => void): RequestHandler {
  return (req, res, next) => {
    const started = performance.now();
    const route = routeTemplate(req.path);
    let written = false;

    const write = () => {
      if (written) return;
      written = true;
      const resolved = res.locals.resolvedLogFields as
        ResolvedLogFields | undefined;
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          level: res.statusCode >= 500 ? "error" : "info",
          method: req.method,
          route,
          status: res.statusCode,
          durationMs: Math.round(performance.now() - started),
          clientIp: clientIp(req),
          ...resolved,
        }),
      );
    };
    res.once("finish", write);
    res.once("close", write);
    next();
  };
}
