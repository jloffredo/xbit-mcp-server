# Spec: portal-api

Module `portal-api` of the multi-user initiative (see [`CAPABILITIES.md`](CAPABILITIES.md)). Status: **approved 2026-11-25**. Plan (done, archived): [`tasks/archive/portal-api-plan.md`](tasks/archive/portal-api-plan.md). It depends on `key-vault` (done) and uses `upsertKey`, `reissueToken`, `revoke` and `status`. It plugs into `http-transport` (built) through `createHttpApp({ apiRouter })`. `portal-ui` depends on this spec's request and response contract only.

## Assumptions

1. **The DCM key proves identity on every request.** Each `/api` call carries the user's current DCM key in its JSON body. The server checks it with `GET {DCM_BASE_URL}/api/v1/me` and acts on the returned user id. There are no sessions, no cookies and no login state. _(Decided 2026-11-25.)_
2. **CSRF has nothing to exploit, and the defences stay anyway.** No request is authorized by anything the browser attaches automatically, such as a cookie or HTTP auth. A cross-site page therefore can't act as a user without already having that user's key. As defence in depth:
   - every endpoint needs `Content-Type: application/json`, which a cross-site request can only send after a CORS preflight;
   - the API never answers that preflight;
   - `http-transport` already rejects a foreign `Origin` with 403 (H7).
3. **The key is never read from the URL, query string, headers or cookies.** It travels only in the JSON request body, the same rule as the token on `/mcp` (http-transport H19). That's why even the read-only status check is a `POST`.
4. **The token never comes in.** No endpoint accepts a token. Revoking with only the MCP URL is out of scope: a user with a leaked URL reissues or revokes using their DCM key. _(Decided 2026-11-25.)_
5. **The token goes out only in an `mcpUrl` field,** and only in the response to the request that created it (register or reissue). It's never shown again, which matches the vault ("returned only when the entry is created").
6. **The identity returned is `dcmUserId` and `username` only.** Nothing else from `/me` is passed on, stored or logged. The UI shows the username so the user can confirm the right account. _(Decided 2026-11-25.)_
7. **A key for an inactive account is rejected.** If `/me` returns `active: false`, nothing is stored. DCM probably rejects such keys itself; this is a second check.
8. **The `/me` response shape is checked at runtime.** The OpenAPI file describes `UserResponse` at the top level, but the v1 tools showed a `success` field in the sandbox's real response. The parser accepts either `UserResponse` itself or `{ data: UserResponse }`, and Task 1 of the plan confirms which one against the sandbox. Anything else counts as a DCM failure, never as a valid user. _(Confirmed 2026-11-26 against the sandbox: a 200 with `{ success, message, data }`, where `data` holds an integer `id`, a string `username`, a boolean `active` and the other `UserResponse` fields plus `is_active_directory`. Both shapes stay accepted.)_
9. **Rate limits are per process and in memory,** like `http-transport` (its assumption 8). The limit on keys DCM rejects exists to stop anyone using the portal to guess DCM keys. _(Defaults decided 2026-11-25.)_
10. **No new dependencies, and no schema change.** Express, zod and the vault cover everything. The vault already writes the audit events, so this module adds no audit table and records no IP addresses or user agents. Recording those would be a schema change, and the key-vault spec makes that an ask-first item.

## Objective

Let any DCM user turn their DCM API key into a personal MCP URL, and later replace the key, get a new URL, check the registration or delete it. Every action is authorized by a key that DCM accepts right now. Nothing a user submits can affect another user's entry, and no key appears anywhere in the server's output. The same holds for tokens, except for that one `mcpUrl` field.

**Consumers:** `portal-ui` (in the browser, same origin) and anyone using `curl` against the same contract. `http-transport` mounts the router.

### Endpoints

All four are `POST` with body `{ "apiKey": "<DCM key>" }` and return JSON. `{PUBLIC_BASE_URL}` is the transport's setting.

| Endpoint                            | Does                                                                                                | Success                                                                                                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/registration`         | Register, or replace the stored key (`upsertKey`). The URL stays the same when replacing.           | **201** `{ "status": "created", "dcmUserId", "username", "mcpUrl": "{PUBLIC_BASE_URL}/mcp/<token>" }` or **200** `{ "status": "updated", "dcmUserId", "username" }`                      |
| `POST /api/v1/registration/status`  | Read the timestamps (`status`)                                                                      | **200** `{ "registered": true, "dcmUserId", "username", "createdAt", "keyUpdatedAt", "tokenIssuedAt", "lastUsedAt", "expiresAt" }` or `{ "registered": false, "dcmUserId", "username" }` |
| `POST /api/v1/registration/reissue` | Replace the token (`reissueToken`). The old URL stops working at once; the stored key is unchanged. | **200** `{ "status": "reissued", "dcmUserId", "username", "mcpUrl" }`                                                                                                                    |
| `POST /api/v1/registration/revoke`  | Delete the entry and its key (`revoke`)                                                             | **200** `{ "status": "revoked", "dcmUserId", "username" }`                                                                                                                               |

Timestamps are ISO 8601 UTC strings. `lastUsedAt` is `null` when the URL was never used.

### Errors

Every error from this router has the body `{ "error": { "code": "<code>", "message": "<fixed text>" } }`. A message never contains anything the client sent.

| Status | `code`               | `message`                                                                  | When                                                                                                         |
| ------ | -------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 400    | `malformed_json`     | `Request body is not valid JSON.`                                          | The body doesn't parse                                                                                       |
| 400    | `invalid_request`    | `Send a JSON object with one field, apiKey, holding your DCM API key.`     | Fails the body schema (P7)                                                                                   |
| 401    | `key_rejected`       | `DCM did not accept this API key. Check that you copied your current key.` | DCM answers `/me` with 401 or 403                                                                            |
| 403    | `account_inactive`   | `This DCM account is inactive.`                                            | `/me` returns `active: false`                                                                                |
| 404    | `not_registered`     | `There is no registration for this DCM user.`                              | reissue or revoke, with no entry                                                                             |
| 404    | `not_found`          | `Not found.`                                                               | Any other `/api` path                                                                                        |
| 405    | `method_not_allowed` | `Use POST.`                                                                | Any other method on the four paths (header `Allow: POST`)                                                    |
| 413    | `body_too_large`     | `Request body is too large.`                                               | Body over 4 KiB                                                                                              |
| 415    | `unsupported_media`  | `Send Content-Type: application/json.`                                     | Any other content type                                                                                       |
| 429    | `rate_limited`       | `Too many requests. Try again later.`                                      | P9 (header `Retry-After` in seconds)                                                                         |
| 500    | `internal`           | `Something went wrong.`                                                    | Anything unexpected, including vault integrity failures                                                      |
| 502    | `dcm_unavailable`    | `Could not check the key with DCM. Try again later.`                       | `/me` times out, can't connect, answers 5xx or anything other than 200/401/403, or returns an unusable shape |
| 503    | `vault_unavailable`  | `The service is temporarily unavailable. Try again later.`                 | `VaultUnavailableError` (header `Retry-After: 5`)                                                            |

There's one exception to this contract. A request with a foreign `Host` or `Origin` is stopped by `http-transport` (H7) before it reaches this router, so its 403 has the transport's JSON-RPC body. `portal-ui` handles any response without an `error.code` by its status alone.

### Acceptance

- **P1. Register.** A key DCM accepts, for a user with no entry, gets **201** and `status: "created"`. `mcpUrl` is `{PUBLIC_BASE_URL}/mcp/<token>`, and that URL works on `POST /mcp/...` with this key (checked through `createHttpApp`).
- **P2. Replace.** A second key for the same `dcmUserId` gets **200** and `status: "updated"`, with no `mcpUrl` in the body. The next `/mcp` request on the unchanged URL reaches DCM with the new key.
- **P3. Reissue.** With an entry, the response is **200** with a new `mcpUrl`. The old URL gets the transport's 404 on its next request; the new one works with the stored key. With no entry, the response is **404** `not_registered`.
- **P4. Revoke.** With an entry, the response is **200** `status: "revoked"`, and the URL gets 404 afterwards. Revoking again gets **404** `not_registered`.
- **P5. Status.** The response is **200** with `registered: true` and the five timestamps, or `registered: false`. It never includes a key or a token.
- **P6. Key verification.** Every endpoint calls `GET {DCM_BASE_URL}/api/v1/me` once, with the submitted key as the `api-key` header and `DCM_TIMEOUT_MS` as the timeout, before touching the vault.
  - The response must hold an integer `id` above 0 and a non-empty string `username` (assumption 8). Otherwise the result is **502**.
  - DCM 401 or 403 gives **401** `key_rejected`.
  - `active: false` gives **403**.
  - A network error, timeout or any other status gives **502**.
  - In every failure case the vault isn't called, which tests check with a spy.
- **P7. Input.**
  - The body must be a JSON object with exactly one property, `apiKey`.
  - After trimming surrounding whitespace, `apiKey` must be 1–1024 characters of visible ASCII (`!`–`~`).
  - Anything else gets **400** `invalid_request`: extra fields, arrays, `null`, numbers, inner spaces, control characters or non-ASCII.
  - A body that doesn't parse gets **400** `malformed_json`. Over 4 KiB gets **413**. A content type other than `application/json` (optionally with a charset) gets **415**. These are checked in this order: limits first, then content type, size, parse and schema.
- **P8. Key placement.** A key sent only as a query parameter, an `api-key` or `Authorization` header, or a cookie gets **400** `invalid_request`, and DCM isn't called. When the body is valid, those other places are ignored.
- **P9. Rate limits.** Both limits are counted per client IP, from `req.ip` under the transport's `trust proxy` setting.
  - **Requests:** every request to `/api` counts, including 404s and 405s. Past `PORTAL_RATE_LIMIT_PER_IP` requests per minute (default 10), the response is **429** with `Retry-After`.
  - **Rejected keys:** each DCM 401 or 403 counts. Once an IP passes `PORTAL_KEY_REJECT_LIMIT_PER_IP` rejected keys in a fixed 15-minute window (default 5), every `/api` request from it gets **429** without calling DCM, until the window ends.
  - Both checks run before the body is parsed. Tests inject a fake clock.
- **P10. Error contract.** Every status in "Errors" has a test that matches the exact body and, where listed, the header. Vault integrity failures give **500**, plus the transport's `vault_integrity_failure` log event. Errors never fall through to Express's default handler or the transport's JSON-RPC error handler.
- **P11. Browser hardening.**
  - No response sets a cookie or any `Access-Control-*` header.
  - `OPTIONS` on any of the four paths gets **405**, so a cross-origin JSON preflight always fails.
  - Every response carries the transport's `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff` (checked again here, because the `mcpUrl` responses depend on them).
- **P12. Request log.** The transport's single log line per request gets these values:
  - `route`: one of `/api/v1/registration`, `/api/v1/registration/status`, `/api/v1/registration/reissue` or `/api/v1/registration/revoke`, and `/api/*` for anything else;
  - `dcmUserId`, once the key is verified;
  - `apiOutcome`, the error `code` or `ok`.

  It never logs the key, the token, `username`, the body or the `/me` response.

- **P13. Leak guard.** A canary key and the token issued for it never appear in any log line, any error `message`, `stack` or `String(err)`, or any response header. They also never appear in a response body, except the token inside `mcpUrl` on 201 and reissue responses. The test drives every path in P1–P12, and the DCM stub echoes the key back in its error bodies. Mutation checks must make the test fail: logging `req.body`, and using `err.message` in an error body.
- **P14. Wiring.**
  - `main.ts` builds the router and passes it to `createHttpApp` as `apiRouter`. With the router mounted, `/api/*` no longer gets the transport's 404.
  - `PORTAL_RATE_LIMIT_PER_IP` and `PORTAL_KEY_REJECT_LIMIT_PER_IP` are validated together with the transport's settings, and the errors are combined into one `ConfigError`.
  - Stdio mode is unchanged.
- **P15. Concurrency.** Ten parallel registrations for one new user produce exactly one entry, and exactly one response is `created` with an `mcpUrl` (the vault guarantees this, and this test pins it at the API level). The others are `updated`.

## Design

### Request flow (inside `/api`, after the transport's log, header, health and Host/Origin steps)

1. `perIp.take(ip)` → 429. Then `rejected.check(ip)` → 429.
2. Route match: an unknown path → 404 `not_found`; a known path with the wrong method → 405.
3. `requireJson` (portal version) → 415. Then `express.json({ limit: "4kb", strict: false })` → 413 or 400 `malformed_json`. (`strict: false` lets valid non-object JSON such as `null` reach the schema, which gives `invalid_request` as P7 requires; changed in Task 4, 2026-11-26.) Then `parseBody` → 400 `invalid_request`.
4. `verifyKey(apiKey)` → `{ dcmUserId, username }`, or 401 (after `rejected.take(ip)`), 403 or 502.
5. `setLogFields(res, { dcmUserId })`.
6. The vault call for this endpoint → 404 `not_registered`, 503 or 500.
7. Send the success body, and set `apiOutcome: "ok"`.

The router ends with its own 404 and its own error handler, so every failure gets the error contract.

### Changes outside `src/portal-api/`

- `src/http/request-log.ts`:
  - `routeTemplate` learns the four portal paths. Matching is exact; anything else stays `/api/*`.
  - Today `setResolvedLogFields` requires `rpcMethod`. It's widened to accept `{ dcmUserId, apiOutcome }` for `/api` routes. `rpcMethod` stays required for `/mcp`.
- `src/http/main.ts`: builds the portal router, using the same `vault`, the DCM settings and the per-IP limits.
- `src/http/config.ts`: parses the two `PORTAL_*` limits. The defaults go in `HTTP_DEFAULTS`.
- `SPEC-http-transport.md`: update H13's `route` list and the "Configuration" table.
- `README.md`: document the API, the two settings, and replacing the sandbox key each day with `POST /api/v1/registration` (the URL stays the same).

## Configuration

Added to the HTTP-mode settings and validated by `loadHttpConfig` in the same style (zod, fixed messages, values never echoed):

| Variable                         | Required | Description                                                                                                                   |
| -------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `PORTAL_RATE_LIMIT_PER_IP`       | no       | `/api` requests per minute per client IP (default `10`, integer 1–10000)                                                      |
| `PORTAL_KEY_REJECT_LIMIT_PER_IP` | no       | Rejected keys per 15 minutes per client IP before the IP is blocked for the rest of that window (default `5`, integer 1–1000) |

The router reuses `DCM_BASE_URL`, `DCM_TIMEOUT_MS` and `PUBLIC_BASE_URL`. There are no new required variables, and the compose stack needs no change.

## Commands

```
Build:            npm run build
Typecheck:        npm run typecheck
Unit tests:       npm test -- tests/portal-api
All + coverage:   npm test -- --coverage
Integration:      npm run test:integration   (Docker; MySQL)
Run:              npm run dev:http            (or the compose stack)
Format:           npx prettier --write .
```

## Project Structure

```
src/portal-api/
  index.ts         → createPortalApiRouter(deps): the only export used outside this folder
  routes.ts        → the four handlers: verify the key, then one vault call each
  verify-key.ts    → verifyKey(dcm, apiKey): GET /me, parse it, map errors (P6)
  body.ts          → requireJson, the JSON parser settings, parseBody (P7, P8)
  errors.ts        → PORTAL_ERRORS (status, code, message), sendPortalError, portalErrorHandler
  limits.ts        → the per-IP and rejected-key limiters, built on src/http/rate-limit.ts
tests/portal-api/
  helpers.ts       → startPortal(): createHttpApp with the router, memory vault, DCM /me stub, fake clock
  registration.test.ts → P1, P2, P15
  reissue-revoke-status.test.ts → P3, P4, P5
  verify-key.test.ts  → P6
  input.test.ts       → P7, P8
  limits.test.ts      → P9
  errors.test.ts      → P10, P11
  request-log.test.ts → P12
  leak-guard.test.ts  → P13
  wiring.test.ts      → P14 (config parsing, router mounted)
tests/integration/
  portal-api.mysql.test.ts → register over HTTP against the real process and MySQL, use the URL,
                             replace, reissue, revoke (P1–P5 end to end)
```

## Code Style

The v1, key-vault and http-transport conventions apply: Prettier, kebab-case files, no `any`, injected dependencies, fixed error strings, secrets passed as values and never written into a message.

```ts
// src/portal-api/routes.ts (excerpt)
export function reissueRoute(deps: RouteDeps): RequestHandler {
  return async (req, res, next) => {
    try {
      const user = await deps.verifyKey(res.locals.apiKey); // throws PortalError
      setLogFields(res, { dcmUserId: user.dcmUserId });
      const token = await deps.vault.reissueToken(user.dcmUserId);
      if (token === null) return sendPortalError(res, "not_registered");
      sendOk(res, 200, {
        status: "reissued",
        ...user,
        mcpUrl: `${deps.publicBaseUrl}/mcp/${token}`,
      });
    } catch (err) {
      next(err); // portalErrorHandler: PortalError / Vault* → fixed bodies
    }
  };
}
```

## Testing Strategy

- **Vitest**, with the same split as before: unit tests in `tests/portal-api/` (memory vault, the `createDcmStub` fetch stand-in from `tests/http/helpers.ts` for DCM `/me`, the real `createHttpApp`), and integration tests in `tests/integration/` (a real process and MySQL through Testcontainers, as in `http.mysql.test.ts`).
- **Through HTTP:** tests send real requests to `createHttpApp` with the router mounted, so the transport's guards, headers and log apply as they will in production. `verifyKey` and `parseBody` also get direct unit tests for their edge cases.
- **The DCM stub** records every `/me` call with its `api-key`, and can be set per test to answer 200 (either shape), 401, 403, 500, an unusable shape, or a hang past the timeout.
- **Coverage:** 90% lines for `src/portal-api/**`, added to `vitest.config.ts` beside the `src/http/**` threshold.
- **Leak guard (P13):** the same approach as the transport's, with its two mutation checks.
- **Tests are named by id** (`P1 …`), so every acceptance criterion can be traced to a test.

## Boundaries

- **Always:**
  - Verify the key with DCM before any vault call, on every endpoint.
  - Use `dcmUserId` from `/me`, never from the request.
  - Send every error through `src/portal-api/errors.ts`.
  - Log through the transport's request log only.
  - Run `npm run typecheck && npm test` before calling a task done, and `npm run test:integration` when wiring changes.
- **Ask first:**
  - Sessions, cookies, or any other way to authorize besides the key.
  - Accepting a token in any request.
  - Returning more of `/me` than `dcmUserId` and `username`.
  - New dependencies.
  - Schema changes, including recording IP addresses or user agents.
  - CORS.
  - Changing endpoint paths, error codes or messages once `portal-ui` uses them.
- **Never:**
  - Read the key from anywhere but the JSON body.
  - Log the key, token, `username`, the body or the `/me` response.
  - Put a submitted value in an error message.
  - Return a token outside `mcpUrl` on 201 or reissue responses.
  - Call DCM with any method but `GET`, or any path but `/api/v1/me`.
  - Use `DCM_API_KEY` or any shared key.
  - Change `/mcp` behavior.

## Success Criteria

1. `npm run typecheck`, `npm test -- --coverage` (at least 90% of lines in `src/portal-api/**`, and `src/http/**` still at 90% or more), `npm run test:integration` and `npm run build` pass. Prettier is clean.
2. P1–P15 each have at least one passing test named with its id.
3. The leak guard passes, and both mutation checks make it fail.
4. The existing http-transport and stdio suites pass. The only changes to them are the planned `routeTemplate` and log-field tests.
5. Manual smoke on the compose stack, with that day's DCM sandbox key, using `curl` (the UI isn't built yet):
   - register and get an `mcpUrl`;
   - `xbit_whoami` works through it from Claude Code;
   - replace the key and the same URL still works;
   - reissue, and the old URL gets 404;
   - revoke, and the new URL gets 404;
   - a wrong key gets 401, and the sixth wrong key within 15 minutes gets 429.
6. The README documents the four endpoints, the two settings and the daily key replacement.

## Resolved Questions

1. **How users prove who they are:** the DCM key in every request, checked with `/me`. No sessions.
2. **Revoking with the token alone:** no. Every action needs the key.
3. **Identity in responses:** `dcmUserId` and `username`.
4. **Rate limits:** 10 requests per minute per IP. Past 5 rejected keys per 15 minutes per IP, that IP is blocked until the window ends.
5. **Inactive accounts:** 403 `account_inactive`, and nothing is stored (accepted with the spec, 2026-11-25).
6. **Status for an unregistered user:** **200** `registered: false`. Reissue and revoke return 404 (accepted with the spec, 2026-11-25).
7. **`/me` response shape:** the sandbox returns the `{ data: UserResponse }` envelope (checked 2026-11-26; assumption 8).

## Open Questions

None.
