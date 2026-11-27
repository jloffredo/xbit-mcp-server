# Tasks: http-transport

Spec: [`SPEC-http-transport.md`](../../SPEC-http-transport.md) · Plan: [`plan.md`](http-transport-plan.md) · Map: [`CAPABILITIES.md`](../../CAPABILITIES.md)

Standard verify for every task: `npm run typecheck && npm test`. Tasks that touch `main.ts`, vault wiring or MySQL also run `npm run test:integration`. Tests are named with the spec's acceptance ids (`H3: …`).

Shared test helpers (from Task 2): `tests/http/helpers.ts` provides `startApp(overrides)`. It builds the in-memory vault (`tests/vault/memory-store.ts` + `createKeyVault`), a stub DCM fetch (`createStubFetch` from `tests/helpers.ts`, which records the path and `api-key`), and `createHttpApp`, listens on port 0, and returns `{ url, vault, dcmRequests, logs, close }`.

---

## Phase 1: Risk first

- [x] **Task 1: `DcmClient` 401 hint and `loadDcmServerConfig`** (S)
  - Description:
    - `DcmClientOptions.unauthorizedMessage?: string`. On a 401, `DcmHttpError` carries it, as a readonly field.
    - `describeError` in `src/tools/shared.ts` uses it for status 401 when it's present. A per-tool `overrides[401]` still wins.
    - `loadDcmServerConfig(env)` in `src/config.ts` returns `{ baseUrl, timeoutMs }`, using the same zod rules as `loadConfig` but without `DCM_API_KEY`.
  - Acceptance:
    - A client with the hint returns that text for a 401 tool result. A client without it returns the v1 message.
    - `loadDcmServerConfig` accepts an env with no key and rejects a bad URL or timeout with the same messages as `loadConfig`.
    - The existing v1 tests pass unchanged.
  - Verify: `npm test -- tests/dcm-client.test.ts tests/shared.test.ts tests/config.test.ts`
  - Files: `src/dcm-client.ts`, `src/tools/shared.ts`, `src/config.ts`, `tests/dcm-client.test.ts`, `tests/config.test.ts`
  - Depends on: none
  - Done 2026-11-25. `DcmHttpError` takes the hint as an optional third constructor argument and only receives it for a 401. `loadConfig` and `loadDcmServerConfig` share one zod schema (`EnvSchema = ServerEnvSchema.extend({ DCM_API_KEY })`) and one parser, so their messages can't drift; a test checks they're identical. The only edit to an existing v1 test is the shared `errorOf` helper's fallback text.

- [x] **Task 2: Thin slice: stateless MCP over `POST /mcp/:token`** (M)
  - Description:
    - `npm install express` and `npm install -D @types/express`.
    - `src/http/app.ts`: `createHttpApp(deps)`. For now it has `express.json({ limit: "256kb" })` and `POST /mcp/:token` → `mcpRoute`.
    - `src/http/mcp-route.ts`, as in the spec's Code Style excerpt:
      - `vault.resolve`; `null` → a plain 404, for now.
      - A new `DcmClient` with the user's key and the hint "DCM rejected your stored API key (401). Register your current key at <PUBLIC_BASE_URL>."
      - `createServer(dcm)`.
      - A stateless `StreamableHTTPServerTransport` (`sessionIdGenerator: undefined`, `enableJsonResponse: true`).
      - On `res.on("close")`: `transport.close()`, then `server.close()`.
    - `tests/http/helpers.ts` (`startApp`) and `tests/http/mcp.test.ts`.
  - Acceptance:
    - **H1:** an SDK `Client` over `StreamableHTTPClientTransport` to `<url>/mcp/<token>` completes `initialize`. `listTools` returns the 25 tools. `xbit_whoami` reaches the stub with the user's key as `api-key`.
    - **H2:** 50 parallel calls alternating two tokens. Every recorded DCM request has the key for its token.
    - **H4 / H5:** `upsertKey` with a new key → the next call uses it. `revoke` → the next call is 404. `reissueToken` → the old token is 404 and the new one works.
    - **H10:** a stub 401 gives the HTTP hint text. The stdio suite still gets the v1 text.
    - Lifecycle: after 20 calls, a counter wrapped around `createServer` shows 20 created and 20 closed.
    - The guard test from v1 is repeated here: every recorded DCM method is `GET`.
    - Record in this file the median of 100 in-process `tools/list` round trips (risk table).
  - Verify: `npm test -- tests/http/mcp.test.ts`, then the standard verify
  - Files: `package.json`, `src/http/app.ts`, `src/http/mcp-route.ts`, `tests/http/helpers.ts`, `tests/http/mcp.test.ts`
  - Depends on: 1
  - Done 2026-11-25.
    - Per-request `McpServer` + 25 tool registrations + stateless transport: **median 3.42 ms, p95 5.39 ms** for an in-process `tools/list` round trip (100 runs after 20 warm-up). That's well under the 20 ms threshold, so nothing needs optimizing.
    - `src/http/config.ts` holds only the `HttpConfig` type for now (`publicBaseUrl`). Task 7 adds the loader and the remaining fields.
    - The stub DCM fetch is a new `createDcmStub` in `tests/http/helpers.ts`, because the v1 stub doesn't record the `api-key` header.
    - Mutation checks, both caught: a shared key in place of `entry.apiKey` (H1, H2, H4, H5 fail), and dropping the `res.on("close")` teardown (lifecycle test fails).
    - Not yet mapped: a 404 has an empty body, and thrown errors go to Express's default handler. Task 3 replaces both.

### Checkpoint A

- [x] `npm run typecheck && npm test` green (407 tests)
- [x] Stateless transport behaves as the spec assumes, with one addition now in the spec: after resolve, the SDK answers 406 unless `Accept` includes both `application/json` and `text/event-stream` (MCP spec requirement; real clients send both).
- [x] Commit

---

## Phase 2: Hardening the endpoint

- [x] **Task 3: Token and vault error responses** (M)
  - Description:
    - `src/http/errors.ts`: the fixed JSON-RPC bodies (`id: null`), `sendRpcError(res, status)`, `toHttpError(err)` and the final error handler, which never reads `err.message`.
    - The route maps `VaultUnavailableError` → 503 with `Retry-After: 5`, and `VaultIntegrityError` → 500 plus one `vault_integrity_failure` log event.
    - `ALL /mcp/:token` other than `POST` → 405 with `Allow: POST`.
    - `/mcp`, `/mcp/` and `/mcp/:token/*` → H3's 404.
  - Acceptance:
    - **H3:** malformed, unknown, revoked and expired (injected `now`) tokens give byte-identical status, headers (excluding `Date`) and body.
    - **H6:** `GET`, `DELETE`, `PUT` and `PATCH` give 405 with `Allow: POST`, and a spy confirms the vault wasn't called.
    - **H9:** a vault stub that throws each error gives 503 with `Retry-After: 5`, or 500. Bodies are fixed. Integrity logs exactly one event.
    - **H19:** a valid token sent in `Authorization: Bearer`, `?token=` or a cookie, with a bad or missing path token, gives H3's 404, and the vault spy sees only the path segment (or no call).
  - Verify: `npm test -- tests/http/`
  - Files: `src/http/errors.ts`, `src/http/mcp-route.ts`, `src/http/app.ts`, `tests/http/errors.test.ts`
  - Depends on: 2
  - Done 2026-11-25.
    - Added beyond the task: a catch-all `app.use(notFound)` for **every** unmatched path. Express's default 404 page is `Cannot GET /path`, which would echo a mistyped URL holding a token (for example `/mpc/<token>`). Tested.
    - `app.set("etag", false)`: responses are `no-store`, and an ETag would only add a per-body fingerprint.
    - `toHttpError` already maps body-parser `entity.too.large` and `entity.parse.failed` by `err.type`. Their tests belong to Task 4 (H8).
    - `HttpAppDeps.log` was added now (default stdout), because H9 needs the integrity event. Task 6 builds the request log on it.
    - When headers were already sent (an error mid-response), the handler destroys the socket instead of writing a second response.
    - Mutation check: removing `app.use(errorHandler(log))` makes the three H9 tests fail.

- [x] **Task 4: Guards: response headers, Host/Origin, content-type, body limits** (M)
  - Description:
    - `src/http/guards.ts`, with each guard exported separately:
      - `securityHeaders`: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and `app.disable("x-powered-by")`;
      - `hostAndOrigin(publicBaseUrl)`;
      - `requireJson` (415).
    - Body-parser errors are mapped by `err.type` to 413 and 400/-32700.
    - Wire them into `app.ts` in the spec's order.
  - Acceptance:
    - **H7:** a wrong `Host` → 403. A foreign `Origin` → 403. No `Origin` → allowed. The matching `Origin` → allowed. No CORS headers on any `/mcp` response. The vault spy isn't called on a 403.
    - **H8:** a 300 KiB body → 413. `text/plain` → 415. `{bad` → 400 with -32700, and the body doesn't echo the input.
    - **H12:** all three headers present and no `X-Powered-By`, on a 200, the 404, a 405 and a 413.
  - Verify: `npm test -- tests/http/`
  - Files: `src/http/guards.ts`, `src/http/errors.ts`, `src/http/app.ts`, `tests/http/guards.test.ts`
  - Depends on: 3
  - Done 2026-11-25.
    - Test harness: `startApp` now binds the port before building the app and sets `publicBaseUrl` to the real origin, because `fetch` can't override `Host`. Wrong-Host and other raw cases use the new `rawRequest` helper over `node:http`.
    - Every H8 case checks that the vault is never called. Before the guards, some of these statuses already came from the SDK or from body-parser, but only after resolve.
    - A request with no `Host` header at all (HTTP/1.0) also gets 403.
    - **For Task 9:** the Host check is app-wide, so a load balancer or orchestrator probe that sends `Host: <pod-ip>` would get 403 on `/healthz` and `/readyz`. Decide there, with the user if it changes the spec, whether health endpoints sit before the Host guard.

- [x] **Task 5: Rate limits** (M)
  - Description:
    - `src/http/rate-limit.ts`: `createFixedWindowLimiter({ limit, windowMs, maxKeys, now })` with `take(key)` and `count(key)`.
    - Per-user limiter after resolve (429 with `Retry-After` set to the seconds left in the window).
    - Per-IP 404 counter: each H3 404 counts, and once it's over the limit, `/mcp` requests from that IP get 429 before content-type and resolve.
    - Set `trust proxy` from `config.trustProxy`.
  - Acceptance:
    - Unit: the window boundary (limit at t, reset at t + windowMs), and eviction keeping the size at or below `maxKeys`.
    - **H11:** request 121 for one user in a minute → 429. Request 1 of the next window → 200. 21 404s from one IP → then even a valid token from that IP → 429, and the vault spy isn't called. Another IP (via `X-Forwarded-For` with trust proxy) isn't affected.
  - Verify: `npm test -- tests/http/rate-limit.test.ts tests/http/`
  - Files: `src/http/rate-limit.ts`, `src/http/mcp-route.ts`, `src/http/app.ts`, `tests/http/rate-limit.test.ts`, `tests/http/limits.test.ts`
  - Depends on: 4
  - Done 2026-11-25.
    - "Limited" means the count in the window is **over** the limit: request 121 for a user gets 429, and an IP is blocked after its 21st 404. The block check (`check`) doesn't count. Only `take` on a resolve miss does.
    - Only tokens that reach the vault and don't resolve count toward the per-IP 404 limit. The `/mcp` and `/mcp/<token>/<more>` 404s never touch MySQL, so they aren't counted.
    - `HttpConfig` gained `trustProxy`, `rateLimitPerToken` and `notFoundLimitPerIp`, and `HTTP_DEFAULTS` in `src/http/config.ts` holds the spec defaults for Task 7's loader to reuse.
    - Extra tests: a reissued token shares the user's count, successful requests don't count toward the 404 limit, and with `trustProxy: false` a spoofed `X-Forwarded-For` doesn't escape the IP limit.
    - Mutation check: removing `notFoundGate` makes 3 tests fail.

- [x] **Task 6: Request log** (S)
  - Description:
    - `src/http/request-log.ts`: middleware that writes one JSON line per request through `deps.log` when the response finishes or closes. The fields are listed in H13.
    - Routes set `res.locals.logFields.route` explicitly. Unmatched requests use `"*"`.
    - `rpcSummary(body)` gives `rpcMethod`, and `tool` when the method is `tools/call`.
  - Acceptance:
    - **H13:** one line for each of 200, 403, 404, 405, 413, 429 and 503. `route` is `/mcp/:token` and never contains the token. `dcmUserId`, `rpcMethod` and `tool` are present only on resolved requests. The line has no `url`, `headers`, `params` or `arguments` key, and the stringified line doesn't contain the argument values sent.
  - Verify: `npm test -- tests/http/request-log.test.ts`
  - Files: `src/http/request-log.ts`, `src/http/mcp-route.ts`, `src/http/app.ts`, `tests/http/request-log.test.ts`
  - Depends on: 4 (can run in parallel with 5)
  - Done 2026-11-25. Two changes from the plan:
    - **Route templates come from classifying `req.path`** in the logger (`routeTemplate`: `/mcp/:token`, `/mcp/*`, `/api/*`, `/healthz`, `/readyz`, `*`), not from each route setting them. A 403 from the app-wide Host guard happens before any route matches, and the classifier only ever returns constant strings.
    - **`rpcMethod` and `tool` are allowlisted:** known MCP method names, and tool names matching `^xbit_[a-z_]{1,60}$`. Anything else is logged as `"other"`. Both fields are client-controlled, and a test sends the token as the method and as the tool name.
    - `level` is `error` for 5xx and `info` otherwise. Batches log `rpcMethod: "batch"`.
    - `clientIp` moved to `request-log.ts` to avoid an import cycle with `mcp-route.ts`. `startApp` collects log lines in `logs` instead of writing to stdout.

### Checkpoint B

- [x] `npm run typecheck && npm test` green (458 tests)
- [x] H1–H13 and H19 each have a named passing test
- [x] Commit, then review with the user before Phase 3 (reviewed 2026-11-25; health endpoints exempt from the Host check)

---

## Phase 3: Process, health and portal slots

- [x] **Task 7: `loadHttpConfig`** (S)
  - Description:
    - `src/http/config.ts` combines `loadDcmServerConfig`, `loadVaultConfig` and the `HTTP_*`/`PUBLIC_BASE_URL`/`PORTAL_UI_DIR` rules from the spec table.
    - All problems are collected into one `ConfigError`.
  - Acceptance:
    - The defaults apply (`127.0.0.1`, `3000`, `loopback`, `120`, `20`).
    - `PUBLIC_BASE_URL`: `http:` allowed only for localhost/127.0.0.1; a path, query or fragment is rejected.
    - `HTTP_TRUST_PROXY` accepts `loopback`, a hop count or a CIDR list.
    - `PORTAL_UI_DIR` must be a readable directory containing `index.html`.
    - **H18:** `DCM_API_KEY` set → "must not be set in HTTP mode".
    - Several bad variables are named in one error, and no value is echoed (canary test).
  - Verify: `npm test -- tests/http/config.test.ts`
  - Files: `src/http/config.ts`, `tests/http/config.test.ts`
  - Depends on: 1 (can run in parallel with 3–6)
  - Done 2026-11-25.
    - Returns `{ app: HttpConfig, listen: { host, port }, dcm, vault }`. `HttpConfig` gained `portalUiDir?` for Task 10.
    - The DCM, vault and HTTP parsers each run, and their messages are joined into one `ConfigError`.
    - `HTTP_TRUST_PROXY` accepts the Express presets `loopback`, `linklocal` and `uniquelocal`, a hop count from 0 to 100, or IPs/CIDRs (v4 and v6, prefix checked). It rejects `true`, because trusting every hop would let any client choose its IP.
    - `PUBLIC_BASE_URL` also rejects credentials, and is normalized to `url.origin`.
    - Caught in my own review: the first version flagged errors with a `"!"` prefix on the returned string, so a valid value starting with `!` would have been treated as an error and echoed. It now uses a `{ ok } | { error }` result type, with a regression test.

- [x] **Task 8: `KeyVault.ping()` across both stores** (M)
  - Description:
    - Add `ping(): Promise<void>` to `VaultStore` and `KeyVault`, wrapped in `guard()` so failures throw `VaultUnavailableError`.
    - MySQL: `SELECT 1` on a pooled connection. Memory fake: resolves, or throws when its test-only `failNext` is set.
    - Add a `ping` case to `vault-contract.ts`.
    - Update the Public API in `SPEC-key-vault.md`.
  - Acceptance:
    - The contract `ping` case passes on both stores. It writes no audit row and changes no `vault_entries` row.
    - The leak guard covers a failing ping with a canary in the driver error.
    - The boundary and leak-guard tests stay green.
  - Verify: `npm test && npm run test:integration`
  - Files: `src/vault/store.ts`, `src/vault/index.ts`, `src/vault/mysql-store.ts`, `tests/vault/memory-store.ts`, `tests/vault/vault-contract.ts` (+ a `SPEC-key-vault.md` doc edit and one leak-guard case)
  - Depends on: none (can start any time)
  - Done 2026-11-25.
    - `VaultStore.ping()` and `KeyVault.ping()` were added. MySQL runs `SELECT 1` on the pool. The memory fake resolves unless it has been closed.
    - Failure cases reuse the existing `failingStore` proxies in `vault.memory.test.ts` and `leak-guard.test.ts`, so the planned `failNext` hook wasn't needed.
    - Contract case on both stores: no row or audit change. `npm test` has 502 tests and `npm run test:integration` has 113, all green.
    - `SPEC-key-vault.md`: `ping` is in the Public API and recorded as acceptance A13, and `http-transport` is listed as its consumer.

- [x] **Task 9: `/healthz` and `/readyz`** (S)
  - Description:
    - `GET /healthz` → 200 `{"status":"ok"}`.
    - `GET /readyz` → `vault.ping()` raced against a 2 s timeout → 200 `{"status":"ready"}`, or 503 `{"status":"unavailable"}`.
    - Both are mounted after the security headers but **before** the Host/Origin guard, and outside the `/mcp` limiters (user decision at Checkpoint B, 2026-11-25). Test: `Host: 10.0.0.7` gets 200 on `/healthz`, but still gets 403 on `/mcp/:token`.
  - Acceptance:
    - **H15:** `/healthz` doesn't call the vault (spy). `/readyz` gives 200 normally, 503 when ping throws, and 503 when ping hangs (fake timers). The bodies are exactly as specified. Neither endpoint calls DCM or changes a limiter count.
  - Verify: `npm test -- tests/http/health.test.ts`
  - Files: `src/http/app.ts`, `src/http/health.ts`, `tests/http/health.test.ts`
  - Depends on: 4, 8
  - Done 2026-11-25.
    - The routes are mounted after `requestLog` and `securityHeaders` and before `hostAndOrigin`, so H12's headers apply, any Host works, and `/mcp` still gets 403 for a wrong Host.
    - The 2 s timeout is `HttpAppDeps.readyTimeoutMs`, injected rather than faked with fake timers, because those deadlock real sockets. One test checks the default actually waits about 2 s.
    - Tests and code were written together. Mutation check: moving the health routes behind the Host guard makes 7 of the 9 tests fail.

- [x] **Task 10: `/api` mount and static portal UI** (S)
  - Description:
    - `deps.apiRouter` is mounted at `/api` behind the same headers and Host/Origin guards. Without it, `/api/*` gets a JSON 404.
    - When `config.portalUiDir` is set: `express.static` (no dotfiles, no directory index redirect), plus an SPA fallback for `GET` with `Accept: text/html` outside `/mcp`, `/api`, `/healthz` and `/readyz`.
  - Acceptance:
    - **H16:** a test router answers at `/api/ping`. Without one, `/api/x` → 404. With a temp UI dir: `/` and `/some/route` (HTML accept) serve `index.html`, `/assets/a.js` serves the file, `/.env` gives 404, and `/mcp/x` and `/healthz` never return `index.html`. Without the dir, `/` → 404.
  - Verify: `npm test -- tests/http/portal-mounts.test.ts`
  - Files: `src/http/app.ts`, `src/http/static-ui.ts`, `tests/http/portal-mounts.test.ts`
  - Depends on: 4
  - Done 2026-11-25.
    - `express.static` and `sendFile` run with `cacheControl`, `etag` and `lastModified` off. By default they set `Cache-Control: public, max-age=0`, which would replace H12's `no-store`. Tested on a file and on `index.html`.
    - The SPA fallback answers `GET` and `HEAD` only, when `req.accepts(["html","json"])` picks `html` (so `*/*` also gets `index.html`). It skips reserved paths and any path with a dot-segment.
    - Even if the UI build contains files under `mcp/` or `api/`, they're never served (fixture plus mutation check: removing the reserved-path check makes the test fail).
    - **For portal-ui:** HTML gets no Content-Security-Policy yet. The portal-ui spec should define one, along with whether hashed assets may be cached (they're `no-store` for now).

- [x] **Task 11: `main.ts`, scripts, graceful shutdown, MySQL integration** (M)
  - Description:
    - `src/http/main.ts`: `loadHttpConfig` → `createMysqlVaultStore` (schema check) → `createKeyVault` → `createHttpApp` → `listen(HTTP_PORT, HTTP_HOST)`.
    - Log one startup line: host, port, and no URLs or secrets.
    - `SIGTERM`/`SIGINT` → `server.close()`, wait up to 10 s for in-flight requests (then destroy the remaining sockets), `vault.close()`, exit 0.
    - Startup errors print only `ConfigError`/`VaultSchemaError` messages or the error name, and exit 1 (same pattern as `src/index.ts`).
    - Scripts: `start:http` and `dev:http`.
  - Acceptance:
    - **H17:**
      - An invalid env exits 1 and names the variables.
      - A pending migration exits 1 with the "run db:migrate" message.
      - SIGTERM during a slow stub DCM call: the call completes, the process exits 0, and the pool is closed.
    - Integration (`tests/integration/http.mysql.test.ts`):
      - the child process runs against the test MySQL and a local stub DCM HTTP server;
      - seed with the vault, `tools/list` works, the key is replaced, then revoked → 404;
      - `/readyz` is 200, then 503 after `docker compose pause mysql` (unpaused after the test).
    - `node dist/index.js` still starts with only the v1 env vars (Success Criterion 4).
  - Verify: `npm run build && npm run test:integration`, then the standard verify
  - Files: `src/http/main.ts`, `package.json`, `tests/http/shutdown.test.ts`, `tests/integration/http.mysql.test.ts`, `vitest.config.ts` (exclude `main.ts` from coverage)
  - Depends on: 5, 6, 7, 9, 10
  - Done 2026-11-25. Differs from the plan:
    - **Lifecycle split out:** the lifecycle lives in a new `src/http/serve.ts` (`serve()` → `{ server, port, stop() }`). `tests/http/shutdown.test.ts` covers it in `npm test` with the in-memory vault: an in-flight call finishes, new connections are refused, the vault closes once, the 10 s timeout destroys what's left, `stop()` is idempotent, and `EADDRINUSE` rejects. `main.ts` is just config → store → vault → app → `serve` → signal handlers, and it's excluded from coverage.
    - **Integration test runs the source:** `tests/integration/http.mysql.test.ts` runs `src/http/main.ts` through `tsx`, like the existing vault command tests, rather than `dist/`, so it can never test a stale build. `node dist/http/main.js` was checked by hand: invalid config prints all five problems and exits 1.
    - **Integration results:**
      - Through the real URL: 25 tools, the user's key reaches a stub DCM HTTP server, key replacement is followed, and revoke gives 404.
      - `/readyz` is 200, then 503 while `docker compose pause mysql`, then 200 again after unpause.
      - SIGTERM exits 0 and logs `stopped`.
      - Neither the token, the keys nor the master key appear in the process output.
      - A pending migration exits 1 with the `db:migrate` message, and invalid config exits 1 naming all six variables.
    - Success Criterion 4: `tests/http/stdio-unchanged.test.ts` starts `src/index.ts` with only `DCM_BASE_URL` and `DCM_API_KEY`.
    - Startup failures print `ConfigError`/`VaultSchemaError` messages, or a fixed message with the error name and a well-formed code (for example `EADDRINUSE`), and nothing else.

### Checkpoint C

- [x] `npm run typecheck && npm test && npm run test:integration && npm run build` green (528 unit, 116 integration)
- [x] `npm run start:http` against the compose MySQL serves a seeded user from MCP Inspector (done 2026-11-27 with the Success Criterion 5 Inspector run below). **Deferred to the manual smoke** (Checkpoint: Complete), since MCP Inspector is interactive. The same path is covered automatically: a real SDK client against the real process and MySQL in `http.mysql.test.ts`.
- [x] Commit

---

## Phase 4: Guarantees and docs

- [x] **Task 12: Leak guard and coverage thresholds** (M)
  - Description:
    - `tests/http/leak-guard.test.ts` uses a canary token (well formed, `xbv1_…`) and a canary key in the vault. It drives every path in H1–H19, plus startup config errors.
    - It captures `deps.log`, `process.stdout` and `process.stderr` (via `util.format`, as the vault leak guard does), every response body and header, and every error `message`, `stack` and `String(err)`.
    - Add a 90% line threshold for `src/http/**` (excluding `main.ts`) to `vitest.config.ts`.
  - Acceptance:
    - **H14:** neither canary appears anywhere captured.
    - Mutation checks, each made temporarily and then reverted, and each recorded here: logging `req.originalUrl` → fails; removing the custom error handler (Express default) → fails; `toHttpError` using `err.message` → fails.
    - `npm test -- --coverage` meets 90% on `src/http/**`.
  - Verify: `npm test -- --coverage`
  - Files: `tests/http/leak-guard.test.ts`, `vitest.config.ts`
  - Depends on: 11
  - Done 2026-11-25.
    - **Coverage:** 23 MCP paths, both rate limits, four kinds of resolve failure (each with canaries in `cause` or `message`), a readyz ping failure, and startup `ConfigError`. Checked against app log lines, console output, stdout and stderr, every response body and header, and the error's `message`, `stack`, `String()` and JSON.
    - **Found, and clarified in the spec (H14):** when the client puts its own token in its JSON-RPC body as the tool name or a tool argument, it comes back in that same response. The SDK answers `Tool <name> not found`, and v1 tool errors name the DCM path built from the argument. Nothing goes to anyone else, and logs still record `"other"` and never the value. Those three cases replace the client's own token before checking the body, and are still checked in full for logs and headers. Every other case is fully strict.
    - **Mutation checks, all caught:** logging `url: req.originalUrl` (6 tests fail); removing the custom error handler so Express's default runs (2 fail); an error body built from `err.message` (2 fail).
    - **Coverage:** `src/http/**` at **99.23% lines** (threshold 90%, `main.ts` excluded). 536 unit tests green.

- [x] **Task 13: README and proven proxy examples** (S)
  - Description:
    - README "HTTP mode" section: what it is, every config variable (matching the spec table), `start:http`, the client command (`claude mcp add --transport http …`), health endpoints, and the proxy requirements (TLS, keep Host, `X-Forwarded-For`, no buffering, **token redaction**).
    - `docs/proxy/Caddyfile.example` and `docs/proxy/nginx.conf.example`.
    - `docs/proxy/verify.sh` runs each proxy in Docker in front of `dev:http`, sends one request, and greps the proxy access log for `/mcp/[redacted]` and the absence of the token.
  - Acceptance:
    - `docs/proxy/verify.sh` passes for both proxies. Record the output here.
    - The README commands match `package.json`, and its variable table matches the spec.
    - `CAPABILITIES.md`: the `http-transport` row is marked done.
  - Verify: `bash docs/proxy/verify.sh`; `npm run build`
  - Files: `README.md`, `docs/proxy/Caddyfile.example`, `docs/proxy/nginx.conf.example`, `docs/proxy/verify.sh`, `CAPABILITIES.md`
  - Depends on: 11
  - Done 2026-11-25.
    - **Found by `verify.sh`:** Caddy's site `log` filter isn't enough. With the upstream down, `reverse_proxy` logs the full request, URI included, through Caddy's **default** logger (`http.log.error.log0`). The example now also filters `log default`.
    - **nginx error log:** it prints the raw request line on upstream errors, and that line can't be reformatted. The example sets the server's `error_log` to `crit`, and the README states the trade-off.
    - **Redaction:** both examples redact any `xbv1_…` anywhere in the logged URI, not just under `/mcp`.
    - **What `verify.sh` does:** runs Caddy 2 and nginx 1.27 with TLS on the host network, using the examples with only the site name, ports and cert paths swapped. It sends four requests: `/mcp/<token>`, a token in the query string, a mistyped path, and one with the upstream down. Then it checks that the token is absent from all proxy logs, that `[redacted]` is present, that the original `Host:port` reached the upstream, and that `X-Forwarded-For` is set.
    - Output (2026-11-25): `PASS caddy … PASS nginx … All proxy checks passed.` Mutation check: switching nginx back to the default `main` log format → `FAIL: nginx: token found in proxy logs`.
    - **README:** new "HTTP mode (multi-user)" section (config table, run, client command, health and logs, proxy requirements). It says plainly that registration (the portal) isn't built yet. The vault section's "not built yet" note is removed. The config table matches the spec's, except that `VAULT_*` is linked rather than repeated. The commands match `package.json`.
    - The spec's "Proxy requirements" and "Project Structure" sections now describe what was built.
    - `CAPABILITIES.md`: http-transport is marked "built; manual smoke pending". It becomes "done" after the smoke test below.

## Added after Phase 4 (user request, 2026-11-25)

- [x] **Task 14: Docker Compose for the whole stack** (M)
  - Description: `Dockerfile`, `.dockerignore`, and in `deploy/`: `compose.yaml` (certs → mysql → migrate → app → caddy, plus `purge`/`rekey` under profile `ops`), `Caddyfile`, `mysql/init/01-users.sh`, `certs/make-certs.sh`, and `env.example`. Plus a README section.
  - Acceptance:
    - `up --wait` from empty volumes reaches healthy, with MySQL TLS verified and least-privilege DB users.
    - Through Caddy: an MCP client lists 25 tools, and a revoked token gets 404.
    - No token appears in any container log.
    - `stop` gives exit 0.
  - Verify: run under a throwaway project (`-p xbit-mcp-verify`, generated secrets in the scratchpad), then `down -v`.
  - Done 2026-11-25. Results:
    - `certs` exits 0. `mysql` is healthy with `require_secure_transport=ON`.
    - `migrate` printed `Applied vault migrations: 1, 2`, running as `vault_migrate`. The app is healthy as `vault_app`, with the CA verified.
    - Via `https://localhost:8443` (Caddy internal CA, trusted via `NODE_EXTRA_CA_CERTS`): `tools=25`. `xbit_whoami` returned the expected "Could not reach DCM" tool error, because the env pointed at the placeholder `dcm.example.org`. After `revoke` the token got 404, and `/readyz` returned 200.
    - The token appeared in no container log (count 0). Caddy logged the URI as `/mcp/[redacted]` 6 times.
    - `vault_app` gets `CREATE command denied`. `vault_migrate` gets `DELETE command denied`. A non-TLS login is refused (`REQUIRE SSL`).
    - `run --rm purge` printed `purged 0 inactive entries`.
    - `stop app`: exit 0, with `stopping` and `stopped` logged.
    - The app logs the client IP as the Docker gateway (`172.25.0.1`), not Caddy's address, so `HTTP_TRUST_PROXY=uniquelocal` works.
    - **Two bugs found and fixed during the run:**
      - `certs` first used Alpine with `network_mode: none`, so `apk add openssl` failed. It now uses `mysql:8.4`, which ships openssl and needs no network.
      - The MySQL entrypoint _sources_ non-executable init scripts, so `set -euo pipefail` in `01-users.sh` leaked into it and broke init on `MYSQL_ONETIME_PASSWORD`. The script is now executable and doesn't set shell options.
    - `.env.*` is gitignored, so the example is named `deploy/env.example`. `deploy/.env` is ignored by the existing `.env` rule.
    - `deploy/Caddyfile` repeats the two redaction filters from `docs/proxy/Caddyfile.example`, which `verify.sh` checks. Only the site address and upstream differ, and the compose run above checked it separately.

### Checkpoint: Complete

- [x] Success Criteria 1–4 and 6 in `SPEC-http-transport.md` verified (2026-11-25)
- [x] Success Criterion 5, Claude Code part (2026-11-25), on the compose stack through Caddy with verified TLS. A throwaway script in the scratchpad looked up the key's user through DCM `/api/v1/me` (user 238) and seeded the vault. Headless `claude -p` with an `http` MCP config then called `xbit_whoami` and `xbit_list_cases` and got real sandbox data. After `revoke`, the same URL returned 404. Neither the token nor the key appears in any container log, and Caddy logged `/mcp/[redacted]`.
- [x] Success Criterion 5, MCP Inspector part (2026-11-27), on the compose stack through Caddy with verified TLS (`NODE_EXTRA_CA_CERTS` set to Caddy's root).
  - **Setup:** the user registered with that day's sandbox key in the portal and put the URL in a scratchpad file, so the URL never went through the conversation.
  - **Inspector CLI** (`npx @modelcontextprotocol/inspector --cli <url> --transport http`), not the interactive UI:
    - `tools/list` returns 25 tools, all `readOnlyHint`.
    - `xbit_whoami` returns `success: true` with the account record.
    - `xbit_list_cases length=5` returns `success: true` with 5 cases.
  - **Logs:** the app logged the 14 requests as `/mcp/:token`. The token appeared 0 times in the app and Caddy logs.
  - **After revoke** in the portal, the same URL gets 404 (raw POST, and Inspector reports the transport's `-32001 Not found`). The URL file was deleted afterwards.
- [x] `npm run typecheck && npm test -- --coverage && npm run test:integration && npm run build` green (536 unit, `src/http` 99.23% lines; 116 integration; Prettier clean)
- [x] Reviewed and approved (by the user, 2026-11-27)
- [x] Next: write the `portal-api` spec (approved 2026-11-25; plan in `tasks/plan.md`)
