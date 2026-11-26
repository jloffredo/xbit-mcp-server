# Tasks: portal-api

Spec: [`SPEC-portal-api.md`](../../SPEC-portal-api.md) · Plan: [`plan.md`](portal-api-plan.md) · Map: [`CAPABILITIES.md`](../../CAPABILITIES.md)

**Standard verify for every task:** `npm run typecheck && npm test`. Tasks that touch `main.ts`, config or MySQL also run `npm run test:integration`. Tests are named with the spec's acceptance ids (`P3: …`).

**Shared test helper, from Task 2:** `tests/portal-api/helpers.ts` provides `startPortal(overrides)`. It calls `startApp` from `tests/http/helpers.ts` with a `makeApiRouter` that builds `createPortalApiRouter` with:

- the same memory vault;
- the DCM stub's `fetch`;
- the bound `publicBaseUrl`;
- a fake clock.

It returns `{ url, vault, dcmRequests, logs, setMe(responder), advance(ms), close }`, plus `post(path, body, init?)`, which returns status, headers and the parsed body.

---

## Phase 1: Risk first

- [x] **Task 1: Confirm the `/me` shape against the sandbox, and `verifyKey`** (S)
  - **Result (2026-11-26):** the sandbox answers 200 with top-level keys `success`, `message`, `data`. `data` holds `id` (integer), `email`, `username` (string), `first_name`, `last_name`, `agency_id`, `role_id`, `active` (boolean) and `is_active_directory`. That's the `data` envelope, which `verifyKey` already accepts; no code change. 23 tests in `tests/portal-api/verify-key.test.ts`; `npm run typecheck && npm test` green (559 tests).
  - Description:
    - **Live check:** a throwaway script in the scratchpad, never in the repo, calls `GET {DCM_BASE_URL}/api/v1/me` with the key from `deploy/.env`. That's only valid on 2026-11-25; on any other day, ask the user for that day's key first.
      - It prints only the structure: the top-level keys, whether there's a `data` envelope, and the types of `id`, `username` and `active`. It prints no values except `id`.
      - Record the result in this task and in the spec's assumption 8, then close Open Question 1.
    - Write `src/portal-api/verify-key.ts`:
      - `verifyKey(dcm, apiKey)` returns `Promise<{ dcmUserId, username }>`, or throws `PortalError("key_rejected" | "account_inactive" | "dcm_unavailable")`.
      - It builds one `DcmClient` per call and reads `UserResponse` either at the top level or under `data`, using a zod schema that ignores extra fields.
    - Write `src/portal-api/errors.ts`, for now with just the `PortalError` class and the code type. Task 2 adds the table.
  - Acceptance (**P6**, as unit tests with a stubbed `fetch`):
    - Exactly one `GET` to `/api/v1/me`, with the key as `api-key`.
    - Both shapes parse.
    - `id` must be an integer above 0 and `username` a non-empty string; otherwise `dcm_unavailable`. This covers `id: "5"`, `id: 0`, a missing `username`, a non-object, non-JSON and an empty body.
    - 401 and 403 → `key_rejected`.
    - 404, 500 and 302 → `dcm_unavailable`.
    - A network error, or a hang past `timeoutMs` (the stub honors `signal`) → `dcm_unavailable`.
    - `active: false` → `account_inactive`. `active` missing → accepted.
    - The thrown error's `message`, `stack` and `String(err)` never contain the key.
  - Verify: `npm test -- tests/portal-api/verify-key.test.ts`, then the standard verify
  - Files: `src/portal-api/verify-key.ts`, `src/portal-api/errors.ts`, `tests/portal-api/verify-key.test.ts`, `SPEC-portal-api.md`
  - Depends on: none

- [x] **Task 2: Thin slice: router, `POST /api/v1/registration`, error table, log-field seam** (M)
  - **Result (2026-11-26):** `tests/portal-api/registration.test.ts` covers P1 (a real SDK client lists 25 tools and `xbit_whoami` reaches DCM with the registered key), P2, the 401 with the vault spy, and the portal 404. A minimal `parseBody` lives in `src/portal-api/body.ts` (its planned home; Task 4 completes it). The transport's `vault_integrity_failure` line is now `logVaultIntegrityFailure` in `src/http/errors.ts`, shared by both error handlers. The router is `caseSensitive` and `strict`, so only the exact paths match. The DCM stub's responder may now be async and gets `init.signal`. Unit: 563 passed. Integration: 116 passed. `src/http` lines 99%.
  - Description:
    - In `src/portal-api/errors.ts`:
      - the full `PORTAL_ERRORS` table, copied word for word from the spec;
      - `sendPortalError(res, code)`, which also sets `apiOutcome`;
      - `sendOk(res, status, body)`, which sets `apiOutcome: "ok"`;
      - `portalErrorHandler(log)`. It maps `PortalError`, `VaultUnavailableError` (503 with `Retry-After: 5`) and `VaultIntegrityError` (500, and logs `vault_integrity_failure` the same way as the transport), maps body-parser errors by `err.type`, and turns anything else into 500. If headers were already sent, it destroys the socket.
    - In `src/portal-api/index.ts`: `createPortalApiRouter(deps)`. For now it has `express.json({ limit: "4kb" })`, a minimal `parseBody` (Task 4 completes it), `POST /v1/registration`, then `apiNotFound` and `portalErrorHandler`.
    - In `src/portal-api/routes.ts`: `registrationRoute`. It calls `verifyKey`, then `upsertKey`.
      - `created` → 201 with `mcpUrl = ${publicBaseUrl}/mcp/${token}`.
      - `updated` → 200 with no `mcpUrl`.
    - In `src/http/request-log.ts`:
      - `ResolvedLogFields` becomes the union `McpLogFields | ApiLogFields`;
      - add `setApiLogFields(res, patch)`, which merges.
      - The four portal paths in `routeTemplate` wait for Task 6.
    - In `tests/http/helpers.ts`: `startApp` gains `makeApiRouter?(ctx: { publicBaseUrl, vault, dcmFetch, now })`.
    - In `tests/portal-api/helpers.ts`: `startPortal`.
  - Acceptance:
    - **P1:** a new user gets 201 with exactly `{ status, dcmUserId, username, mcpUrl }`. A real SDK `Client` (`connectClient`) on `mcpUrl` lists 25 tools, and `xbit_whoami` reaches the stub with that key.
    - **P2:** a second key for the same user gets 200 with exactly `{ status: "updated", dcmUserId, username }`. The next `/mcp` call on the unchanged URL reaches DCM with the new key.
    - DCM 401 → 401 `key_rejected`, and the vault is never called (spy).
    - An unknown `/api` path gets 404 `not_found` in the portal shape, not the JSON-RPC shape.
    - The existing `tests/http/**` suite passes unchanged.
  - Verify: `npm test -- tests/portal-api tests/http`, then the standard verify
  - Files: `src/portal-api/{index,routes,errors}.ts`, `src/http/request-log.ts`, `tests/http/helpers.ts`, `tests/portal-api/{helpers,registration.test}.ts`
  - Depends on: 1

### Checkpoint A

- [x] Standard verify green
- [x] A key registered through `POST /api/v1/registration` gives an `mcpUrl` that a real MCP client can use
- [x] Commit

---

## Phase 2: The rest of the contract

- [x] **Task 3: Status, reissue and revoke, plus concurrent registration** (M)
  - **Result (2026-11-26):** `tests/portal-api/reissue-revoke-status.test.ts` covers P3, P4, P5 and the rejected-key case on all four endpoints, with spies on every vault method. P15 is in `registration.test.ts`; it passed as soon as it was written, because the vault already guarantees one entry per user, and it now pins that at the API level. The four handlers share `withVerifiedUser` (verify, log `dcmUserId`, then one vault call). Unit: 573 passed. `src/http` lines 99%, `src/portal-api` 89% (threshold comes with Task 8).
  - Description:
    - Add `statusRoute`, `reissueRoute` and `revokeRoute` in `routes.ts`, following the spec's Code Style excerpt, and mount them.
    - Timestamps are sent as `toISOString()`. `lastUsedAt` is `null` when the URL was never used.
  - Acceptance:
    - **P3:** reissue gives 200 `{ status: "reissued", dcmUserId, username, mcpUrl }`. The old URL gets the transport's exact H3 404; the new URL works with the stored key. With no entry, the response is 404 `not_registered`.
    - **P4:** revoke gives 200 `{ status: "revoked", dcmUserId, username }`, and the URL gets 404 afterwards. A second revoke gets 404 `not_registered`.
    - **P5:** status gives `registered: true` with the five ISO timestamps (`lastUsedAt` is non-null after one `/mcp` call), or `registered: false` with `dcmUserId` and `username`. The body has no key and no token; this is checked with a recursive scan against both values.
    - **P15:** 10 parallel `POST /api/v1/registration` calls for one new user give exactly one 201 with an `mcpUrl` and nine `updated` responses, and `vault.status` shows one entry.
    - Each endpoint gets 401 for a rejected key and makes no vault call.
  - Verify: `npm test -- tests/portal-api`, then the standard verify
  - Files: `src/portal-api/{routes,index}.ts`, `tests/portal-api/{reissue-revoke-status,registration}.test.ts`
  - Depends on: 2

- [x] **Task 4: Body rules, key placement, 404/405/`OPTIONS`** (M)
  - **Result (2026-11-26):** `tests/portal-api/input.test.ts` has 53 cases for P7, P8 and the 405/404 rules. Changed from the plan: the JSON parser runs with `strict: false`. With `strict: true`, a body of `null` or `5` got `malformed_json`, but P7 lists both as `invalid_request`, and they are valid JSON. The schema still rejects every non-object. The spec's Request flow line is updated to match. Also added: PATCH among the 405 cases, and 404 for a trailing slash, a different case, an extra segment and `/api/v2`. Unit: 626 passed. `src/http` lines 99%, `src/portal-api` 94%.
  - Description:
    - Write `src/portal-api/body.ts`:
      - `requireJson`, which accepts `application/json` with an optional charset and otherwise gives 415;
      - `jsonBody = express.json({ limit: "4kb", strict: false, type: "application/json" })` (`strict: false`: see the result below);
      - `parseBody`, a zod `strictObject({ apiKey })` with trimming and a `^[!-~]{1,1024}$` check after the trim. It stores the value in `res.locals.apiKey`. On failure it gives 400 `invalid_request` and never forwards zod's issues.
    - `methodNotAllowed` sends 405 with `Allow: POST` and covers `OPTIONS`.
  - Acceptance:
    - **P7, input:**
      - Extra field, array, `null`, number, empty string, whitespace only, an inner space, a control character, a non-ASCII character, and 1025 characters → 400 `invalid_request`.
      - Surrounding whitespace is trimmed, and the trimmed key is what DCM receives.
      - Bad JSON → 400 `malformed_json`. A body over 4 KiB → 413. `text/plain`, a form body or no content type → 415.
      - The order is checked: an oversized `text/plain` body gets 415, not 413.
    - **P8:** a key sent only as `?apiKey=` or `?api-key=`, an `api-key` header, `Authorization: Bearer`, or a cookie gets 400, and DCM isn't called. With a valid body, those places are ignored: DCM receives the body's key.
    - `GET`, `PUT`, `DELETE` and `OPTIONS` on each of the four paths → 405 with `Allow: POST`, and no `Access-Control-*` header.
  - Verify: `npm test -- tests/portal-api/input.test.ts`, then the standard verify
  - Files: `src/portal-api/{body,index,errors}.ts`, `tests/portal-api/input.test.ts`
  - Depends on: 2 (run after 3: both edit `index.ts`)

- [x] **Task 5: Rate limits** (S)
  - **Result (2026-11-26):** `tests/portal-api/limits.test.ts` covers P9 with the fake clock: the 11th request gets 429 with `Retry-After: 60` and then `30` after 30 s, 404s and 405s count, and the window resets. The 6th rejected key gets 429 (not 401), after which a valid key from the same IP is blocked without a DCM call for 15 minutes, while another IP still registers. Valid keys and DCM 502s never count. Without trust proxy, a spoofed `X-Forwarded-For` doesn't get around the limit. The limits are a required `limits` dep of the router; Task 7 feeds them from config. Unit: 631 passed. `src/portal-api` lines 95%.
  - Description:
    - Write `src/portal-api/limits.ts`. Each router gets two `createFixedWindowLimiter` instances: per-IP requests (60 s) and rejected keys (15 minutes).
    - Its middleware runs first in the router and does `perIp.take`, then `rejected.check`.
    - `verifyKey` failures with `key_rejected` call `rejected.take(ip)` before throwing.
    - 429 responses carry `Retry-After` set to the limiter's `retryAfterSeconds`.
  - Acceptance (**P9**, using a fake clock):
    - The 11th request in one minute gets 429 with `Retry-After`. The 404s and 405s count too. The window resets after `advance(60_000)`.
    - The 6th rejected key in 15 minutes gets 429, and so does a request with a _valid_ key from the same IP afterwards, without calling DCM. After `advance(15 * 60_000)` the IP works again.
    - A second IP is unaffected. With `HTTP_TRUST_PROXY` set, the IP comes from `X-Forwarded-For`.
    - A valid key never counts as rejected, and neither does a 502 from DCM.
  - Verify: `npm test -- tests/portal-api/limits.test.ts`, then the standard verify
  - Files: `src/portal-api/{limits,index,routes}.ts`, `tests/portal-api/limits.test.ts`
  - Depends on: 4

- [x] **Task 6: Request log fields** (S)
  - **Result (2026-11-26):** `tests/portal-api/request-log.test.ts` drives 15 requests (each outcome, the path variants, a key in the query) and checks each one's single log line, and that no line holds a key, a token, the username or other `/me` fields, or DCM's error body. `routeTemplate` maps the four exact paths to themselves (13 new cases in `tests/http/request-log.test.ts`; H13's existing tests unchanged). **Found and fixed:** Express's `/api` mount ignores case and strips the prefix, so `POST /API/v1/registration` registered (201). The router now gives 404 `not_found` unless `req.baseUrl` is exactly `/api`, and `routeTemplate` logs any-case `/api` paths as `/api/*`. The case variants are added to `input.test.ts`. Unit: 645 passed.
  - Description:
    - `routeTemplate` maps the four exact paths to themselves. Anything else under `/api` stays `/api/*`, including trailing slashes, case variants and extra segments.
    - Handlers call `setApiLogFields(res, { dcmUserId })` right after `verifyKey` succeeds.
  - Acceptance (**P12**):
    - One line per request, with the correct `route`, `status` and `apiOutcome` (`ok` or the error code). `dcmUserId` is present only after the key was verified.
    - No line contains the key, the token, `username`, any part of the body or the `/me` response.
    - `/api/v1/registration/`, `/API/v1/registration` and `/api/v1/registration/x` all log `/api/*`.
    - The existing H13 tests pass unchanged.
  - Verify: `npm test -- tests/portal-api/request-log.test.ts tests/http/request-log.test.ts`, then the standard verify
  - Files: `src/http/request-log.ts`, `src/portal-api/routes.ts`, `tests/portal-api/request-log.test.ts`, `tests/http/request-log.test.ts`
  - Depends on: 2

### Checkpoint B

- [x] Standard verify green
- [x] P1–P9, P12 and P15 each have a named passing test
- [x] Commit, then review with the user before Phase 3 (committed; review pending)

---

## Phase 3: Wiring and guarantees

- [x] **Task 7: Config, `main.ts` wiring, MySQL integration test** (M)
  - **Result (2026-11-26):** `loadHttpConfig` returns `portal: { rateLimitPerIp, keyRejectLimitPerIp }`, validated with the other settings in one `ConfigError` (10 new cases in `tests/http/config.test.ts`). The defaults are a separate `PORTAL_DEFAULTS`, not `HTTP_DEFAULTS`, because tests spread `HTTP_DEFAULTS` into the app's `HttpConfig`, which has no portal fields. Assembly moved into `createHttpModeApp` (`src/http/http-mode.ts`), which `main.ts` calls, so `tests/portal-api/wiring.test.ts` can check the mount and the configured limit without MySQL. `tests/integration/portal-api.mysql.test.ts` runs the full flow and P15 against MySQL through the real process. Mutation check: with `apiRouter` removed from `createHttpModeApp`, both integration tests fail on the transport's 404. Unit: 657 passed. Integration: 118 passed. Build and Prettier clean.
  - Description:
    - In `src/http/config.ts`:
      - `HttpEnvSchema` adds `PORTAL_RATE_LIMIT_PER_IP` (1–10000) and `PORTAL_KEY_REJECT_LIMIT_PER_IP` (1–1000);
      - `HttpModeConfig.portal` is `{ rateLimitPerIp, keyRejectLimitPerIp }`;
      - `HTTP_DEFAULTS` gains 10 and 5.
    - `main.ts` builds `createPortalApiRouter({ vault, dcm: config.dcm, publicBaseUrl, limits })` and passes it as `apiRouter`.
    - Write `tests/integration/portal-api.mysql.test.ts`. It runs the real `src/http/main.ts` process through tsx against MySQL and a stub DCM HTTP server, as in `http.mysql.test.ts`:
      1. register;
      2. use the URL with an SDK client;
      3. replace the key;
      4. reissue;
      5. revoke;
      6. check that the old and new URLs both give 404;
      7. run P15's 10 parallel registrations against MySQL.
  - Acceptance (**P14**):
    - Config tests:
      - the defaults apply;
      - out-of-range and non-integer values are rejected with fixed messages that don't echo the value;
      - portal problems are reported in the same `ConfigError` as DCM, vault and HTTP problems.
    - In the real process, `/api/v1/registration` is served and doesn't return the transport's 404.
    - The integration flow passes on MySQL.
    - The stdio suite passes unchanged.
  - Verify: standard verify plus `npm run test:integration`
  - Files: `src/http/{config,main}.ts`, `tests/http/config.test.ts`, `tests/portal-api/wiring.test.ts`, `tests/integration/portal-api.mysql.test.ts`
  - Depends on: 3, 4, 5, 6

- [x] **Task 8: Error contract sweep, browser hardening, leak guard, coverage threshold** (M)
  - **Result (2026-11-26):** `tests/portal-api/errors.test.ts` reads the "Errors" table straight from `SPEC-portal-api.md` (13 rows, and every row must have a trigger). It drives each code over HTTP and checks the exact body, `Content-Type`, `Allow`/`Retry-After`, and the P11 headers, plus `vault_integrity_failure` in the log for 500. It also covers the foreign Origin/Host JSON-RPC 403, `OPTIONS` with a real preflight on all four paths, and the hardening headers on every success response. Changing one message in `errors.ts` fails it. `tests/portal-api/leak-guard.test.ts` uses nine canaries and the issued tokens. It covers P1–P5 and both MCP URLs; every DCM failure, with the stub echoing the key; every P7/P8 form; 404/405/403; both 429s; four kinds of vault failure on all four paths; and every `verifyKey` error's `message`, `stack`, `String(err)`, JSON and `inspect`. Mutation checks, run by hand: logging `req.body` from the router fails 6 of 7 tests (the `verifyKey` test doesn't touch the router), and putting `err.message` into the error body fails the unexpected-error case. Node's JSON.parse messages for these bodies don't quote the canary, so only that case catches it. Also fixed: the leak guard's `afterEach` now resets the app before checking, so one failure isn't repeated by the next test. Unit: 683 passed. Lines: `src/portal-api` 98.5% (threshold 90% now in `vitest.config.ts`), `src/http` 99.25%. Integration: 118 passed.
  - Description:
    - `tests/portal-api/errors.test.ts` loops over the spec's error table and drives each code over HTTP. Each response is compared with the exact body and header. For 503 the vault throws `VaultUnavailableError`; for 500 it throws `VaultIntegrityError`, and for 500 the log must also contain `vault_integrity_failure`.
    - It also checks the foreign-`Origin` exception: the transport's JSON-RPC 403.
    - Write `tests/portal-api/leak-guard.test.ts`, the same approach as `tests/http/leak-guard.test.ts`:
      - a canary key and the token issued for it;
      - the DCM stub echoes the key in its error bodies;
      - every path in P1–P12 runs, including every malformed form in P7 and P8;
      - it captures `log`, stdout, stderr, all headers and bodies, and every error's `message`, `stack` and `String(err)`.
    - In `vitest.config.ts`: a `src/portal-api/**` threshold of 90% of lines.
  - Acceptance:
    - **P10:** every row of the error table matches, and no portal response has a JSON-RPC body (except the Origin/Host 403).
    - **P11:**
      - no `Set-Cookie` and no `Access-Control-*` header on any response;
      - `OPTIONS` gives 405;
      - every response has `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`.
    - **P13:** the canary key appears nowhere. The token appears only inside `mcpUrl` on 201 and reissue bodies.
    - Mutation checks, run by hand and recorded here: logging `req.body` from the router, and putting `err.message` into an error body. Each must make the leak guard fail.
    - Coverage of `src/portal-api/**` is at least 90%, and `src/http/**` stays at 90% or more.
  - Verify: `npm test -- --coverage`, then the standard verify
  - Files: `tests/portal-api/{errors,leak-guard}.test.ts`, `vitest.config.ts`
  - Depends on: 7

- [x] **Task 9: README, http-transport spec and `CAPABILITIES.md`** (S)
  - **Result (2026-11-26):** The README has a "Portal API: registering a key" section under HTTP mode. It covers the four endpoints, the error table, the daily key replacement (same URL), the shared-NAT warning, and two `curl` forms. One is an `xbit_portal` function that prompts for the key and sends it on stdin through the `printf` builtin; the other reads a `chmod 600` body file. The README also has the two settings in the HTTP configuration table and `apiOutcome` in the request-log notes, and the "Registration isn't built yet" note is replaced. `SPEC-http-transport.md`: H13's `route` list names the four portal paths and `apiOutcome`, and the Configuration table has both `PORTAL_*` rows. Both `curl` forms ran on the rebuilt compose stack (the smoke script pulls the function out of the README itself).
  - Description:
    - In the README, add a "Portal API" section:
      - the four endpoints, with `curl` examples that read the key from a file or a prompt, never the shell history;
      - the error codes;
      - the two settings;
      - "Each day: `POST /api/v1/registration` with the new sandbox key; the URL stays the same";
      - the note that a shared NAT shares the rejected-key limit.
    - Update `SPEC-http-transport.md`: H13's `route` list and the Configuration table.
    - Update `CAPABILITIES.md`: the portal-api row (built; smoke pending).
  - Acceptance:
    - Each `curl` example in the README is run against `npm run dev:http` with the stub or the compose stack before committing.
    - Prettier is clean.
  - Verify: `npx prettier --check .`
  - Files: `README.md`, `SPEC-http-transport.md`, `CAPABILITIES.md`
  - Depends on: 8

### Checkpoint: Complete

- [x] Success Criteria 1–4 and 6 in `SPEC-portal-api.md` verified (2026-11-26: every P1–P15 id has at least one named test; the leak guard and both mutation checks are recorded under Task 8)
- [x] Success Criterion 5, the manual smoke. Run it on the compose stack, rebuilt, with that day's sandbox key; ask the user if the key in `deploy/.env` isn't from that day. Use `curl` with the key in a request body read from a file outside the repo:
  - register;
  - `xbit_whoami` through `mcpUrl` from Claude Code;
  - replace the key, and the same URL still works;
  - reissue, and the old URL gets 404;
  - revoke, and the new URL gets 404;
  - a wrong key gets 401, and the sixth wrong key within 15 minutes gets 429.

  Then search every container log for the key and both tokens.

  **Result (2026-11-26):** run on the rebuilt stack through Caddy with that day's key, read from `deploy/.env` and never printed. Results: register 201; `xbit_whoami` OK; replace (file body) 200 `updated`, and the same URL still works; status shows all five timestamps; reissue gives a new token, the old URL gets 404 and the new one works; revoke 200, and the new URL gets 404; wrong keys 1–5 get 401 and the 6th gets 429. Across all 116 lines of container logs (app, Caddy, MySQL), the key and both tokens appear 0 times, and every `/api` line has the right `route` and `apiOutcome`. `xbit_whoami` ran through the MCP SDK client here; the user then checked it from Claude Code, and it works (2026-11-26).

- [x] `npm run typecheck && npm test -- --coverage && npm run test:integration && npm run build` green, and Prettier clean (2026-11-26: 683 unit, 118 integration)
- [x] `CAPABILITIES.md` marks portal-api as done
- [x] Reviewed and approved (2026-11-26)
- [x] Next: write the `portal-ui` spec (approved 2026-11-26; plan in `tasks/plan.md`)
