# Spec: http-transport

Module `http-transport` of the multi-user initiative (see [`CAPABILITIES.md`](CAPABILITIES.md)). Status: **approved 2026-11-25; done 2026-11-27**. Plan (done, archived): [`tasks/archive/http-transport-plan.md`](tasks/archive/http-transport-plan.md). It depends on `key-vault` (done) and uses `KeyVault.resolve`, `close` and a new `ping` (see "Changes outside `src/http/`").

## Assumptions

1. **Stateless Streamable HTTP.** Every `POST /mcp/{token}` gets its own `McpServer`, `StreamableHTTPServerTransport` (`sessionIdGenerator: undefined`, `enableJsonResponse: true`) and `DcmClient`, all thrown away when the response closes. No `Mcp-Session-Id`, no SSE stream, no server-initiated messages. The 25 GET-only tools don't need any of them. _(Decided 2026-11-25.)_
2. **No cache of resolved entries.** Every request calls `vault.resolve(token)`: one indexed MySQL lookup plus one AES-GCM decrypt. So a revoke or a key replacement takes effect on the very next request, and a plaintext key lives only for the length of one request. _(Decided 2026-11-25.)_
3. **Deployed behind a TLS-terminating reverse proxy** (nginx, Caddy or a load balancer). Node listens on plain HTTP on a private address (default `127.0.0.1`). The app doesn't load certificates. _(Decided 2026-11-25.)_
4. **The token is accepted in the path only**, as `CAPABILITIES.md` decided. `Authorization`, query strings, cookies and bodies are never read as a token. _(Confirmed 2026-11-25.)_ Express never logs, but **the reverse proxy's access log will contain the token unless it is told not to.** This module ships proxy config examples that redact it (see "Proxy requirements") and can't enforce more than that.
5. **HTTP mode is a second entrypoint.** `node dist/index.js` (stdio, `bin`) is unchanged and needs no `VAULT_*` or `HTTP_*` variables. `node dist/http/main.js` is the multi-user server. They share `createServer` and the tool catalogue.
6. **Express 5** (already approved, 5.3.0 is present as an SDK dependency) becomes a direct dependency. `@types/express` is added as a dev dependency. _(Approved 2026-11-25.)_
7. **One process for MCP, `/api` and the UI.** This module owns the HTTP server, mounts the router that `portal-api` will provide under `/api`, and serves the built `portal-ui` files. Until those modules exist, `/api/*` returns 404 and the UI is off.
8. **Rate limits are per process, in memory.** Running several instances multiplies the effective limit. That's acceptable for now: tokens are 256-bit random values, so the limits protect MySQL and DCM from load, not tokens from guessing.

## Objective

Let any DCM user point an MCP client at their personal URL, `https://<host>/mcp/<token>`, and use the same 25 read-only tools as v1, with DCM deciding what that user's key can see. No user ever sees another user's data, key or token, and nothing in the server's output (logs, errors, headers, bodies) contains a token or key.

**Consumers:** MCP clients (Claude Code `--transport http`, Claude Desktop, MCP Inspector). The operator runs the server. `portal-api` plugs its router into this server.

### Acceptance

- **H1. Happy path.** With a live token, `initialize`, `tools/list` and `tools/call` work over `POST /mcp/{token}`. `tools/list` returns exactly the 25 v1 tools, and each call sends that user's decrypted key as `api-key` to `DCM_BASE_URL`.
- **H2. Isolation.** Interleaved concurrent requests for two tokens each reach DCM with their own key only (50 parallel calls, alternating tokens, checked per DCM request).
- **H3. Unknown token.** A malformed, unknown, revoked or expired token gets **404** with one fixed body, `{"jsonrpc":"2.0","error":{"code":-32001,"message":"Not found"},"id":null}`. Status, headers and body are the same in all four cases.
- **H4. Key replacement.** After `upsertKey` with a new key for the same user, the next request to the unchanged URL uses the new key. No restart is needed.
- **H5. Revocation and reissue.** After `revoke`, or `reissueToken` for the old token, the next request with that token gets H3's 404. A request already in flight finishes with the key it resolved.
- **H6. Methods.** `GET`, `DELETE` and any other method on `/mcp/{token}` get **405** with `Allow: POST`, before the vault is looked up.
- **H7. Host and Origin.** A `Host` that isn't the host of `PUBLIC_BASE_URL` gets **403**. A request with an `Origin` header other than the origin of `PUBLIC_BASE_URL` also gets **403**, which blocks DNS rebinding and browser-based calls from other sites. Both checks run before the vault lookup. Requests without `Origin` (normal for agents) are allowed. `/mcp` sends no CORS headers. `/healthz` and `/readyz` are exempt from this check (H15). _(Decided 2026-11-25.)_
- **H8. Bad requests.** A body over 256 KiB gets **413**. A `Content-Type` other than `application/json` gets **415**. Invalid JSON gets **400** with JSON-RPC `-32700` and a fixed message that never echoes the body. All of these go through the app's own error handler, never Express's default one.
- **H9. Vault failures.** `VaultUnavailableError` gets **503** with `Retry-After: 5` and a fixed JSON-RPC error. `VaultIntegrityError` gets **500** with a fixed error and logs one `vault_integrity_failure` event at level `error`. Neither response says which kind of failure it was beyond the status code.
- **H10. Stored key rejected by DCM.** If DCM answers 401 for a stored key (for example, the user rotated their key in DCM), the tool result is `isError: true` with "DCM rejected your stored API key (401). Register your current key at <PUBLIC_BASE_URL>." Stdio mode keeps the v1 message, "Check DCM_API_KEY."
- **H11. Rate limits.** More than `HTTP_RATE_LIMIT_PER_TOKEN` requests per minute (default 120) for one token get **429** with `Retry-After`. More than `HTTP_NOT_FOUND_LIMIT_PER_IP` 404s per minute (default 20) from one client IP make that IP's further `/mcp` requests get **429** before the vault lookup, until the window ends. The client IP comes from Express `trust proxy` settings.
- **H12. Response headers.** Every response has `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`, and none has `X-Powered-By`.
- **H13. Request log.** Each request writes exactly one JSON line to stdout: `time`, `level`, `method`, `route` (a template such as `/mcp/:token` or `/healthz`, never the real path; the four portal-api paths `/api/v1/registration`, `/api/v1/registration/status`, `/api/v1/registration/reissue` and `/api/v1/registration/revoke` as themselves, and any other `/api` path as `/api/*`), `status`, `durationMs`, `clientIp`, and for resolved MCP requests `dcmUserId` and the JSON-RPC `rpcMethod` (plus `tool` for `tools/call`). Portal API requests add `apiOutcome` and, once the key is verified, `dcmUserId` (SPEC-portal-api P12). Tool arguments, headers, bodies, query strings and the raw URL are never logged.
- **H14. No leaks.** A leak-guard test sends a canary token and canary key through every path in H1–H13 and startup. Neither canary may appear in any log line, any response body or header, or any error `message`, `stack` or `String(err)`. One exception, clarified in Task 12: a value the client itself put in its JSON-RPC body can come back in the response to that same request. Examples are the SDK's `Tool <name> not found` and the v1 tool errors that name the DCM request path built from an argument. Nothing reaches anyone else, and that value still never appears in logs, headers or any other response. _(2026-11-25; exception approved by the user 2026-11-25)_
- **H15. Health and readiness.** `GET /healthz` returns 200 `{"status":"ok"}` without touching the vault or DCM (liveness). `GET /readyz` calls `vault.ping()` with a 2 s timeout and returns 200 `{"status":"ready"}`, or 503 `{"status":"unavailable"}` when MySQL can't be reached or the ping times out. Neither body includes any detail. Neither endpoint calls DCM or counts toward the rate limits. Both run **before** the Host and Origin check, so load-balancer and orchestrator probes that send `Host: <ip>` work. They still get H12's headers. The exemption is safe because they return only a fixed status word and never read a token, call DCM or reveal anything else. _(Decided 2026-11-25.)_
- **H16. Portal mount points.** `createHttpApp({ apiRouter })` mounts `apiRouter` at `/api`. Without it, `/api/*` gets 404. When `PORTAL_UI_DIR` is set, files in it are served at `/`, and any other `GET` that accepts `text/html` and isn't under `/mcp`, `/api`, `/healthz` or `/readyz` gets `index.html` (SPA fallback). When it isn't set, those paths get 404. UI responses also carry the portal-ui CSP (SPEC-portal-ui U12); a request that falls through to a 404 doesn't. With `PORTAL_NOTICE` set, every response that delivers `index.html` carries one fixed notice meta tag (SPEC-exposure X15).
- **H17. Startup and shutdown.** Invalid config exits 1 with one `ConfigError` naming every bad variable and echoing no value. A pending migration exits 1 with the vault's "run db:migrate" message. `SIGTERM` and `SIGINT` stop new connections, wait up to 10 s for in-flight requests, close the vault pool and exit 0.
- **H18. No global key.** `DCM_API_KEY` set in HTTP mode is a `ConfigError` ("must not be set in HTTP mode"), so a shared key can never be used by accident in place of a user's key.
- **H19. Token in the path only.** `POST /mcp` with no token segment, and `POST /mcp/{token}/anything`, get H3's 404. A request with a valid token in `Authorization: Bearer …`, `?token=…` or a cookie, and a bad or missing token in the path, also gets H3's 404 without the header, query or cookie being read. The vault is called only with the path segment.

## Design

### Request flow (`POST /mcp/:token`)

```
security headers → Host / Origin check (403) → method check (405)
→ per-IP 404 limiter (429) → content-type (415) → express.json({ limit: "256kb" }) (413/400)
→ vault.resolve(token)        null → 404 + count for per-IP limiter
                              VaultUnavailableError → 503 · VaultIntegrityError → 500
→ per-token limiter (429), keyed by dcmUserId
→ new DcmClient({ baseUrl, apiKey, timeoutMs, unauthorizedMessage })
→ createServer(dcm) + new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
→ server.connect(transport); transport.handleRequest(req, res, req.body)
→ res.on("close"): transport.close(), server.close()
```

- After resolve, the SDK transport itself answers **406** (JSON-RPC `-32000`, a fixed SDK message) when `Accept` doesn't include both `application/json` and `text/event-stream`, as the MCP Streamable HTTP spec requires. Real clients always send both. An unknown token still gets H3's 404 first, so the 406 reveals nothing about tokens. _(Found in Task 2.)_
- The per-token limiter is keyed by `dcmUserId`, not by the token, so the token is never held in a long-lived map.
- `req.params.token` is read once by the route handler and goes only to `vault.resolve`. No other middleware reads it.
- The JSON-RPC errors that this module returns itself (403, 404, 405, 413, 415, 429, 500, 503) all use `"id": null` and fixed messages from one table in `src/http/errors.ts`.

### Changes outside `src/http/`

- `src/config.ts`: add `loadDcmServerConfig(env)`, which reads `DCM_BASE_URL` and `DCM_TIMEOUT_MS` without `DCM_API_KEY`. `loadConfig` (stdio) keeps its current behavior.
- `src/dcm-client.ts` and `src/tools/shared.ts`: `DcmClientOptions` gains an optional `unauthorizedMessage`. A 401 response throws `DcmHttpError` carrying it, and the 401 mapping in `shared.ts` uses it when present. Stdio never sets it, so its output stays the v1 message and the existing tests keep passing. `createServer` is unchanged. _(Changed from a `createServer` option during planning: the client is already built per request, and this avoids threading an option through all five tool files.)_
- `src/vault/` (key-vault API addition, approved 2026-11-25): `KeyVault.ping(): Promise<void>` and `VaultStore.ping()`. MySQL runs `SELECT 1` on a pooled connection. The in-memory fake resolves, unless the test makes it fail. Failures throw `VaultUnavailableError`. `ping` writes no audit event and doesn't touch any row. The shared contract suite gains a `ping` case that runs against both stores. `SPEC-key-vault.md` Public API is updated to match.
- `package.json`: `express` in dependencies, `@types/express` in devDependencies, and new scripts `start:http` and `dev:http`.

### Proxy requirements (documented in the README, not enforced)

- Terminate TLS, forward to `HTTP_HOST:HTTP_PORT`, pass the original `Host` header, and set `X-Forwarded-For`.
- **Keep tokens out of every proxy log.** `docs/proxy/` has tested Caddy and nginx examples, and `docs/proxy/verify.sh` runs both in Docker with TLS and checks their logs, including with the upstream down. _(Updated in Task 13.)_
  - Both redact any `xbv1_…` token anywhere in the logged URI, so a mistyped path or a query string is covered as well as `/mcp/<token>`.
  - **Caddy** also filters its `log default`, because `reverse_proxy` logs the request URI there on upstream errors, outside the site's access log.
  - **nginx**'s error log prints the raw request line on upstream errors and can't be reformatted, so the example sets that server's `error_log` to `crit`. The trade-off: no nginx upstream-error lines for it.
- Don't buffer or cache `/mcp` responses.

## Configuration

Parsed by `loadHttpConfig(env)` in `src/http/config.ts`, which combines `loadDcmServerConfig` and `loadVaultConfig`, in the same style as both: zod, fixed messages, no value echoed.

| Variable                         | Required            | Description                                                                                                                                                                                                         |
| -------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`                | yes                 | Public origin, e.g. `https://mcp.example.org`. It must be `https:`, or `http:` only for `localhost`/`127.0.0.1`. No path, query or fragment. It sets the Host and Origin allowlist (H7) and the portal link in H10. |
| `HTTP_HOST`                      | no                  | Bind address (default `127.0.0.1`)                                                                                                                                                                                  |
| `HTTP_PORT`                      | no                  | Port (default `3000`)                                                                                                                                                                                               |
| `HTTP_TRUST_PROXY`               | no                  | Express `trust proxy`: `loopback` (default), a hop count, or comma-separated IPs/CIDRs. Used only to find the client IP.                                                                                            |
| `HTTP_RATE_LIMIT_PER_TOKEN`      | no                  | Requests per minute per user (default `120`)                                                                                                                                                                        |
| `HTTP_NOT_FOUND_LIMIT_PER_IP`    | no                  | 404s per minute per client IP before that IP is blocked for the rest of the window (default `20`)                                                                                                                   |
| `PORTAL_UI_DIR`                  | no                  | Directory of the built `portal-ui`. When unset, no UI is served.                                                                                                                                                    |
| `PORTAL_RATE_LIMIT_PER_IP`       | no                  | `/api` requests per minute per client IP (default `10`). See `SPEC-portal-api.md` P9.                                                                                                                               |
| `PORTAL_KEY_REJECT_LIMIT_PER_IP` | no                  | Rejected keys per 15 minutes per client IP (default `5`). See `SPEC-portal-api.md` P9.                                                                                                                              |
| `DCM_BASE_URL`                   | yes                 | As in v1                                                                                                                                                                                                            |
| `DCM_TIMEOUT_MS`                 | no                  | As in v1 (default `30000`)                                                                                                                                                                                          |
| `DCM_API_KEY`                    | **must not be set** | See H18                                                                                                                                                                                                             |
| `VAULT_*`                        | yes                 | As in `SPEC-key-vault.md`. HTTP mode needs `VAULT_DB_*`, `VAULT_MASTER_KEYS` and `VAULT_INACTIVITY_DAYS`.                                                                                                           |

## Commands

```
Build:        npm run build                    # unchanged; also emits dist/http/main.js
Start (HTTP): npm run start:http               # node dist/http/main.js (operator adds --env-file=…)
Dev (HTTP):   npm run dev:http                 # tsx src/http/main.ts
Start (stdio): node dist/index.js              # unchanged
Unit tests:   npm test                         # includes tests/http/*, no Docker
Integration:  npm run test:integration         # adds tests/integration/http.mysql.test.ts
Typecheck:    npm run typecheck
Client:       claude mcp add --transport http xbit-remote https://<host>/mcp/<token>
```

## Project Structure

As built (updated 2026-11-25, Task 13):

```
src/http/
  main.ts          → entrypoint: loadHttpConfig → createMysqlVaultStore → createKeyVault → createHttpApp → serve, signal handling
  serve.ts         → serve(): listen, startup/stop log lines, graceful stop (drain ≤ 10 s, then close the vault)
  config.ts        → loadHttpConfig, HttpConfig, HTTP_DEFAULTS
  app.ts           → createHttpApp(deps): Express (never listens)
  mcp-route.ts     → POST /mcp/:token (resolve → per-user limit → DcmClient → McpServer → transport), per-IP 404 gate
  guards.ts        → security headers, Host/Origin check, content-type check
  health.ts        → /healthz, /readyz (mounted before the Host guard)
  static-ui.ts     → portal UI files + SPA fallback, reserved paths excluded, PORTAL_UI_CSP (U12)
  rate-limit.ts    → fixed-window counter with injected clock and bounded size
  request-log.ts   → one JSON line per request: route templates, allowlisted RPC/tool names
  errors.ts        → fixed JSON-RPC error bodies and the app's error handler
tests/http/
  helpers.ts             → startApp (in-memory vault, stub DCM fetch, real port), rawRequest, connectClient
  mcp.test.ts            → H1, H2, H4, H5, H10, per-request lifecycle, GET-only guard
  errors.test.ts         → H3, H6, H9, H19, unmatched paths
  guards.test.ts         → H7, H8, H12
  rate-limit.test.ts, limits.test.ts → H11
  request-log.test.ts    → H13
  leak-guard.test.ts     → H14
  health.test.ts         → H15
  portal-mounts.test.ts  → H16
  shutdown.test.ts       → H17 (serve(), in-process)
  config.test.ts         → H18 and the rest of the configuration rules
  stdio-unchanged.test.ts → Success Criterion 4
tests/integration/
  http.mysql.test.ts     → H1, H4, H5, H15, H17: src/http/main.ts as a child process against MySQL 8.4 and a stub DCM server
docs/proxy/
  Caddyfile.example, nginx.conf.example → TLS + token redaction
  verify.sh                             → runs both in Docker and checks their logs
```

`createHttpApp` takes `{ vault, dcm: { baseUrl, timeoutMs, fetch? }, config, apiRouter?, log?, now?, readyTimeoutMs?, createServer? }`, so tests inject the in-memory vault, a stub `fetch`, a clock and a readiness timeout.

## Code Style

The v1 and key-vault conventions: Prettier, kebab-case files, no `any`, injected dependencies, fixed-string errors. Secrets are values passed along, never part of a message:

```ts
// src/http/mcp-route.ts (excerpt)
export function mcpRoute(deps: McpRouteDeps): RequestHandler {
  return async (req, res, next) => {
    let entry: ResolvedEntry | null;
    try {
      entry = await deps.vault.resolve(req.params.token);
    } catch (err) {
      return next(toHttpError(err)); // 503 / 500, fixed bodies; never err.message
    }
    if (!entry) return deps.notFound(req, res); // H3 body; counts toward the IP limit
    if (!deps.perUser.take(entry.dcmUserId)) return sendRpcError(res, 429);

    const dcm = new DcmClient({
      ...deps.dcm,
      apiKey: entry.apiKey,
      unauthorizedMessage: deps.unauthorizedMessage,
    });
    const server = createServer(dcm);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => void transport.close().then(() => server.close()));
    res.locals.log = { dcmUserId: entry.dcmUserId, ...rpcSummary(req.body) };
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}
```

## Testing Strategy

- **Unit (`npm test`):**
  - `config`: defaults, each invalid value, `DCM_API_KEY` rejected, `PUBLIC_BASE_URL` rules, no echoed values.
  - `rate-limit`: window boundaries with an injected clock, a reset after the window, and eviction so memory stays bounded.
- **HTTP (`npm test`, no Docker):** `createHttpApp` on `listen(0)` with the in-memory vault (`tests/vault/memory-store.ts` + `createKeyVault`) and a stub DCM `fetch` that records each request's path and `api-key`. A real SDK `Client` over `StreamableHTTPClientTransport` drives H1, H2, H4, H5 and H10. Raw `fetch` drives the status-code cases (H3, H6–H9, H11, H12, H15, H16, H19).
- **Guard test, as in v1:** the stub DCM `fetch` asserts that only `GET` is ever issued through the HTTP path too.
- **Leak guard (H14):** canary token and key, all paths, with stdout and stderr captured. It reuses the approach of `tests/vault/leak-guard.test.ts`. Mutation checks: logging `req.originalUrl`, or using Express's default error handler, must make it fail.
- **Integration (`npm run test:integration`):** start `dist/http/main.js` as a child process against the test MySQL. Seed an entry with the vault, list tools through the real URL against a stub DCM HTTP server, replace the key, revoke, check that `/readyz` is 200 and turns 503 after the MySQL container is paused, then send `SIGTERM` and expect exit 0. A pending migration makes it exit 1.
- **Boundary:** the existing `tests/vault/boundary.test.ts` already covers `src/http/` (imports only through `src/vault/index.ts`).
- **Manual smoke:** with the DCM sandbox key of the day (supplied at run time, never written to the repo), seed an entry with a throwaway script outside the repo, start `npm run dev:http`, and call `xbit_whoami` and `xbit_list_cases` from MCP Inspector and from Claude Code using `--transport http`.
- **Coverage:** at least 90% of lines in `src/http/**`, excluding `main.ts`, which integration runs as a child process.

## Boundaries

- **Always:**
  - Build a new `McpServer`, transport and `DcmClient` for each request, and close them when the response closes.
  - Run the Host, Origin and method checks before `vault.resolve`.
  - Log route templates only.
  - Send every error through `src/http/errors.ts`.
  - Run `npm run typecheck && npm test` before calling a task done, and also `npm run test:integration` when `main.ts` or vault wiring changes.
- **Ask first:**
  - Caching resolved entries.
  - Session mode or SSE streams.
  - Any dependency beyond `express` and `@types/express`.
  - Adding CORS.
  - Changing the fixed error bodies, which clients may match on.
- **Never:**
  - Read a token from anywhere but the `/mcp/:token` path segment (no `Authorization`, query, cookie or body).
  - Log `req.url`, `req.originalUrl`, `req.params`, headers, bodies or tool arguments.
  - Put a token or key in any error message, header or response.
  - Fall back to a shared DCM key.
  - Issue non-GET DCM requests.
  - Serve UI files for `/mcp`, `/api`, `/healthz` or `/readyz` paths.
  - Bind to `0.0.0.0` by default.
  - Change stdio behavior or its config requirements.

## Success Criteria

1. `npm run typecheck`, `npm test -- --coverage` (at least 90% of lines in `src/http/**`), `npm run test:integration` and `npm run build` pass.
2. H1–H19 each have at least one passing automated test, named with its id.
3. The leak-guard test passes, and the two mutation checks (logging `originalUrl`, using Express's default error handler) make it fail.
4. Stdio is unchanged: the existing v1 test suite passes untouched, and `node dist/index.js` starts with only the v1 env vars.
5. Manual smoke: MCP Inspector and Claude Code (`--transport http`) list 25 tools and get real sandbox data from `xbit_whoami` and `xbit_list_cases` through a seeded URL. After `revoke`, the same URL gets 404.
6. The README documents HTTP mode, every config variable, and the proxy token-redaction requirement, with both example configs.

## Resolved Questions

1. **`@types/express`:** approved as a dev dependency.
2. **Rate-limit defaults:** 120 requests per minute per user, and 20 404s per minute per IP (H11).
3. **`dcmUserId` in request logs:** accepted (H13).
4. **Readiness probe:** add `/readyz` now, backed by a new `KeyVault.ping()` (H15).
5. **Token transport:** the path only. `/mcp` never accepts a token from `Authorization`, the query string, a cookie or the body (H19). Proxy log redaction stays a documented deployment requirement.

## Known Behavior

- **`/mcp` matches any case.** Express's routing ignores case by default, so `POST /MCP/<token>` (or `/Mcp/...`) is served exactly like `/mcp/<token>`: the token is checked the same way, every H3/H19 rule applies, and nothing leaks. The request log's `routeTemplate` is case-sensitive, so such a request is logged with `route: "*"` instead of `/mcp/:token`. Harmless, and left as is. Found during portal-api Task 6, 2026-11-26. portal-api handles the same Express behavior on `/api` by answering 404 unless the prefix is exactly `/api` (SPEC-portal-api P12).

## Open Questions

None.
