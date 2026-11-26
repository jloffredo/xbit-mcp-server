# Implementation Plan: portal-api

Spec: [`SPEC-portal-api.md`](../../SPEC-portal-api.md) (approved 2026-11-25). Module map: [`CAPABILITIES.md`](../../CAPABILITIES.md). Task checklist: [`portal-api-todo.md`](portal-api-todo.md). Earlier plans (v1, key-vault, http-transport) are in [`tasks/archive/`](./). http-transport still has two open items there: the MCP Inspector check, which the user runs, and its final review.

## Overview

Build `src/portal-api/`, an Express `Router` that `http-transport` mounts at `/api`. It has four `POST` endpoints, and each one:

1. verifies the submitted DCM key with `GET /api/v1/me`;
2. makes exactly one vault call, for the `dcmUserId` DCM returned;
3. answers with the fixed JSON contract.

There are two risks, and both come first.

- **What `/me` really returns.** The spec's assumption 8 says the real response may not match the OpenAPI file. Task 1 checks the live sandbox before `verifyKey` is written against it.
- **Plugging a router into the transport's pipeline.** The router has to work with the transport's request log, guards and error handler. Task 2 proves this with one endpoint end to end, including using the returned `mcpUrl` on `/mcp`, before anything else is added.

After that, the remaining endpoints, input rules, limits and log fields are added onto a working path. Wiring into `main.ts` and the MySQL integration test come last.

## Architecture Decisions

- **`createPortalApiRouter(deps)` returns a `Router` and never reads env.** It is the only export of `src/portal-api/index.ts`, and `main.ts` is the only caller outside tests.

  ```ts
  interface PortalApiDeps {
    vault: Pick<KeyVault, "upsertKey" | "reissueToken" | "revoke" | "status">;
    dcm: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch };
    publicBaseUrl: string; // builds mcpUrl
    limits: { perIp: number; keyRejectPerIp: number }; // P9
    log?: (line: string) => void; // vault_integrity_failure event; default stdout
    now?: () => number; // limiter windows
  }
  ```

- **`verifyKey` reuses `DcmClient`.** It builds a client per call with the submitted key, calls `get("/api/v1/me")`, and maps the outcome:
  - `DcmHttpError` with status 401 or 403 → `key_rejected`;
  - any other `DcmHttpError`, `DcmNetworkError` or an unusable body → `dcm_unavailable`;
  - `active: false` → `account_inactive`.

  This way the timeout, URL building and `GET`-only rule come from v1 code that's already tested. It returns only `{ dcmUserId, username }`, and the rest of `/me` is dropped right there.

- **One error table, separate from the JSON-RPC one.** `src/portal-api/errors.ts` has `PORTAL_ERRORS` (code → status, message, extra headers), the `PortalError` class (carries a code only), `sendPortalError`, and `portalErrorHandler(log)` as the router's last handler.
  - Errors are mapped by class (`PortalError`, `VaultUnavailableError`, `VaultIntegrityError`) or by body-parser's `err.type`. `err.message` is never read.
  - The router ends with its own 404 and error handler. A portal error therefore never reaches the transport's JSON-RPC handler (P10).
- **The request log is owned by the transport.** The router only fills in fields.
  - `routeTemplate` gets an exact-match list of the four paths.
  - `ResolvedLogFields` becomes a union of the MCP shape (`rpcMethod` required) and the API shape `{ dcmUserId?, apiOutcome }`.
  - A `setApiLogFields(res, patch)` helper merges `dcmUserId` and `apiOutcome` into the fields. `sendPortalError` and `sendOk` set `apiOutcome`, so no handler can forget it.
- **The middleware order is fixed, cheap checks first** (spec "Request flow"):

  ```
  router.use(limits)                          // perIp.take, rejected.check → 429
  for each path: router.route(path)
    .post(requireJson, jsonBody, parseBody, handler)  // 415 → 413/400 → 400
    .all(methodNotAllowed)                    // 405 Allow: POST, OPTIONS included
  router.use(apiNotFound)                     // 404 not_found
  router.use(portalErrorHandler(log))
  ```

- **The limits reuse `createFixedWindowLimiter`**, the transport's limiter, with no changes: per-IP requests over 60 s, and rejected keys over 15 minutes.
  - `rejected.check(ip)` blocks requests before DCM is called.
  - `rejected.take(ip)` runs only on a DCM 401 or 403.
- **Tests mount the router through the real `createHttpApp`.** `startApp` in `tests/http/helpers.ts` gains a `makeApiRouter(ctx)` option, because `publicBaseUrl` is only known after the port is bound. A new `startPortal()` helper in `tests/portal-api/helpers.ts` wraps it, with the memory vault, the DCM stub and a fake clock.
  - The DCM stub's responder may return a `Promise` and honors `init.signal`, so a test can make DCM hang past the timeout (P6).
  - Using the existing fetch stub instead of an HTTP server is recorded in the spec's Testing Strategy.
- **The config stays in one loader.** `loadHttpConfig` parses `PORTAL_RATE_LIMIT_PER_IP` and `PORTAL_KEY_REJECT_LIMIT_PER_IP` and returns them as `portal: { rateLimitPerIp, keyRejectLimitPerIp }` in `HttpModeConfig`, with defaults in `HTTP_DEFAULTS`. Problems are still reported together in one `ConfigError`.

## Dependency Graph

```
T1 /me shape (live sandbox) + verifyKey (P6)
 └── T2 Thin slice: router + POST /registration + errors + log fields seam (P1 P2)
      ├── T3 status / reissue / revoke + concurrency (P3 P4 P5 P15)
      ├── T4 Body, key placement, 404/405/OPTIONS (P7 P8, part of P10 P11)
      │    └── T5 Rate limits (P9)
      └── T6 Request log fields (P12)                  ── parallel with T3–T5
T3 T4 T5 T6 → T7 Config + main.ts + MySQL integration (P14)
T7 → T8 Error contract sweep, browser hardening, leak guard, coverage (P10 P11 P13)
T8 → T9 Docs (README, http-transport spec, CAPABILITIES)
T9 → manual smoke with that day's sandbox key (Success Criterion 5)
```

## Task List

Full details for each task (description, acceptance, verification, files) are in [`todo.md`](portal-api-todo.md).

### Phase 1: Risk first

- [ ] Task 1: Confirm the `/me` shape against the sandbox, and `verifyKey` (P6) (S)
- [ ] Task 2: Thin slice: router, `POST /api/v1/registration`, error table, log-field seam (P1, P2) (M)

### Checkpoint A: a key registered through `/api` gives an `mcpUrl` that works on `/mcp`

### Phase 2: The rest of the contract

- [ ] Task 3: Status, reissue and revoke, plus concurrent registration (P3, P4, P5, P15) (M)
- [ ] Task 4: Body rules, key placement, 404/405/`OPTIONS` (P7, P8) (M)
- [ ] Task 5: Rate limits (P9) (S)
- [ ] Task 6: Request log fields (P12) (S)

### Checkpoint B: P1–P9, P12 and P15 green in memory; review with the user

### Phase 3: Wiring and guarantees

- [ ] Task 7: Config, `main.ts` wiring, MySQL integration test (P14) (M)
- [ ] Task 8: Error contract sweep, browser hardening, leak guard, coverage threshold (P10, P11, P13) (M)
- [ ] Task 9: README, http-transport spec and `CAPABILITIES.md` (S)

### Checkpoint: Complete

- [ ] All six Success Criteria in the spec verified, including the `curl` smoke on the compose stack with that day's sandbox key
- [ ] `CAPABILITIES.md` marks portal-api as done

## Risks and Mitigations

| Risk                                                                                                        | Impact | Mitigation                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/me` doesn't match either shape in assumption 8, for example a different envelope or a string `id`         | Med    | Task 1 checks the live sandbox first. If neither shape fits, stop, update assumption 8 with the user, then write `verifyKey`.                                                       |
| A portal error reaches the transport's JSON-RPC error handler or Express's default one, which prints stacks | High   | The router has its own last 404 and error handler from Task 2. Task 8 sweeps every row of the error table and adds a mutation check (`err.message` in a body).                      |
| Body-parser or zod errors quote the submitted key                                                           | High   | Map by `err.type` and by class only, and never forward zod's issues. The leak guard in Task 8 submits the canary key in every malformed form (extra field, inner space, oversized). |
| Widening `ResolvedLogFields` loosens the `/mcp` log (for example `rpcMethod` becoming optional there)       | Med    | A discriminated union keeps `rpcMethod` required for MCP fields. The existing H13 tests run unchanged in Task 6.                                                                    |
| The rejected-key limit locks out real users behind a shared NAT                                             | Low    | It's per process and resets after 15 minutes, and it's configurable. The README says this. It's accepted as the price of stopping key guessing.                                     |
| The user's display data (`username`) leaks into logs                                                        | Med    | `verifyKey` returns `username` only toward the response body. Task 6's log test and Task 8's leak guard assert it's absent from every log line.                                     |
| The manual smoke needs a DCM key that resets daily                                                          | Low    | Use the key the user put in `deploy/.env` on the same day, otherwise ask for that day's key. Pass it through env or the request body only.                                          |

## Parallelization

- Task 6 only needs Task 2's seam and can run alongside Tasks 3–5.
- Tasks 3 and 4 both edit `routes.ts` or `index.ts`, so run them one after the other to avoid conflicts.
- Tasks 7–9 are sequential.
- `portal-ui` can start its spec now. Its only contract with this module is the endpoint and error tables in `SPEC-portal-api.md`.

## Open Questions

None. Task 1 confirmed the `/me` shape on 2026-11-26: the sandbox uses the `{ data: UserResponse }` envelope.
