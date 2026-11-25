# Implementation Plan: http-transport

Spec: [`SPEC-http-transport.md`](../../SPEC-http-transport.md) (approved 2026-11-25). Module map: [`CAPABILITIES.md`](../../CAPABILITIES.md). Task checklist: [`http-transport-todo.md`](http-transport-todo.md). Completed plans (v1, key-vault) are in [`tasks/archive/`](./).

## Overview

Build `src/http/`, a stateless Streamable HTTP front end. It resolves `/mcp/{token}` through the vault, builds a `DcmClient` with that user's key for the length of one request, and serves the same 25 tools as stdio. The riskiest part is the SDK's stateless transport under Express 5 with a pre-parsed body and per-request teardown, so Task 2 proves it end to end with a real MCP client before any guard or limit is added. Everything after that is layered onto a working path, one acceptance id at a time. The process entrypoint, MySQL and the proxy come last, because the in-memory vault and a stub DCM `fetch` cover all behavior up to that point.

## Architecture Decisions

- **`createHttpApp(deps)` returns an Express app and never listens.** Tests call `app.listen(0)` and use real `fetch` and a real SDK `Client`, so no supertest is needed. `main.ts` is the only file that reads env, opens MySQL, listens and handles signals.

  ```ts
  interface HttpAppDeps {
    vault: Pick<KeyVault, "resolve" | "ping">;
    dcm: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch };
    config: HttpConfig; // publicBaseUrl, trustProxy, limits, portalUiDir
    apiRouter?: Router; // portal-api, later
    log?: (line: string) => void; // default: process.stdout.write
    now?: () => number; // rate-limit windows
  }
  ```

- **The middleware order is fixed and cheap-first** (spec "Request flow"): headers → Host/Origin → method → per-IP 404 limiter → content-type → `express.json({ limit: "256kb" })` → resolve → per-user limiter → MCP. Each guard is a small named middleware in `guards.ts`, so the order is visible in `app.ts` and each one is tested alone.
- **One error table.** `src/http/errors.ts` holds every fixed JSON-RPC body (403, 404, 405, 413, 415, 429, 500, 503, -32700) and the app's final error handler. Body-parser errors are mapped by `err.type` (`entity.too.large`, `entity.parse.failed`), never by `err.message`, because Node's `JSON.parse` message quotes part of the input.
- **The 401 hint lives on `DcmClient`.** `DcmClientOptions.unauthorizedMessage` travels on the thrown `DcmHttpError`, and `describeError` uses it for status 401. `createServer` and the five tool files don't change (spec updated during planning).
- **The SDK transport's own DNS-rebinding options stay off.** Host and Origin are checked by our guard against `PUBLIC_BASE_URL`, before the vault, so one place owns the rule and its 403 body.
- **The per-request lifecycle is tied to `res.on("close")`.** `transport.close()` and then `server.close()` run whether the response finished or the client went away. A test counts open servers to prove nothing builds up.
- **Rate limiting is a hand-written fixed-window counter** (`rate-limit.ts`, about 50 lines, injected clock) with a cap on tracked keys (default 10,000; the oldest window is evicted first). Two instances: per `dcmUserId` and per client IP for 404s. No new dependency.
- **Request logging** sets `res.locals.logFields`, filled in by the route (`route`, `dcmUserId`, `rpcMethod`, `tool`). One `res.on("finish"/"close")` hook writes the line. The route template is set explicitly by each route, not taken from `req.route`, so an unmatched path logs `route: "*"` instead of the raw URL.
- **`ping()` is added to the vault API before `/readyz`** (Task 8). It is a key-vault change, approved in the spec's Resolved Questions, so it goes through the shared contract suite for both stores, and `SPEC-key-vault.md` is updated.
- **Proxy examples are proven, not just written.** Task 12 runs Caddy and nginx in Docker in front of the app and checks that their access logs show `/mcp/[redacted]`. This is a one-off script under `docs/proxy/`, not part of `npm test`.

## Dependency Graph

```
T1 DcmClient 401 hint + loadDcmServerConfig
 └── T2 Thin slice: createHttpApp + POST /mcp/:token (H1 H2 H4 H5 H10)
      ├── T3 Token errors: 404/405/path-only, vault errors (H3 H6 H9 H19)
      │    └── T4 Guards: headers, Host/Origin, content-type, body (H7 H8 H12)
      │         ├── T5 Rate limits (H11)
      │         └── T6 Request log (H13)
      ├── T7 HTTP config: loadHttpConfig (H18)            ── parallel with T3–T6
      ├── T8 Vault ping (key-vault)  → T9 /healthz /readyz (H15)
      └── T10 /api mount + static UI (H16)
T5 T6 T7 T9 T10 → T11 main.ts, scripts, shutdown, MySQL integration (H17)
T11 → T12 Leak guard + coverage (H14)  ·  T13 README + proxy examples
T12 T13 → manual smoke (sandbox key of the day)
```

## Task List

Full details for each task (description, acceptance, verification, files) are in [`todo.md`](http-transport-todo.md).

### Phase 1: Risk first

- [ ] Task 1: `DcmClient` 401 hint and `loadDcmServerConfig` (S)
- [ ] Task 2: Thin slice: stateless MCP over `POST /mcp/:token` with the in-memory vault (M)

### Checkpoint A: a real MCP client lists and calls tools through a token URL

### Phase 2: Hardening the endpoint

- [ ] Task 3: Token and vault error responses (H3, H6, H9, H19) (M)
- [ ] Task 4: Guards: response headers, Host/Origin, content-type, body limits (H7, H8, H12) (M)
- [ ] Task 5: Rate limits (H11) (M)
- [ ] Task 6: Request log (H13) (S)

### Checkpoint B: H1–H13 and H19 green, in memory

### Phase 3: Process, health and portal slots

- [ ] Task 7: `loadHttpConfig` (H18) (S)
- [ ] Task 8: `KeyVault.ping()` across both stores (key-vault API change) (M)
- [ ] Task 9: `/healthz` and `/readyz` (H15) (S)
- [ ] Task 10: `/api` mount and static portal UI (H16) (S)
- [ ] Task 11: `main.ts`, scripts, graceful shutdown, MySQL integration (H17) (M)

### Checkpoint C: `npm run start:http` serves a seeded user against MySQL

### Phase 4: Guarantees and docs

- [ ] Task 12: Leak guard and coverage thresholds (H14) (M)
- [ ] Task 13: README and proven proxy examples (S)

### Checkpoint: Complete

- [ ] All six Success Criteria in the spec verified, including the manual smoke with that day's sandbox key
- [ ] `CAPABILITIES.md` marks http-transport as done

## Risks and Mitigations

| Risk                                                                                                                                                                                                  | Impact | Mitigation                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The SDK's stateless `StreamableHTTPServerTransport` behaves differently from what the spec assumes under Express 5 (pre-parsed body, `enableJsonResponse`, the `Accept` header it requires, teardown) | High   | Task 2 proves it with a real SDK `Client` first. If it needs changes (for example the client's `Accept: application/json, text/event-stream`), the spec is updated before Task 3. |
| Body-parser or Express default handling leaks input into errors or logs                                                                                                                               | High   | The custom error handler is in place from Task 3. Errors are mapped by `err.type`. Task 12's mutation checks prove that the default handler and `originalUrl` logging get caught. |
| The proxy rewrites `Host`, so every request gets 403                                                                                                                                                  | Med    | The README and proxy examples say to pass the original Host. Task 13 runs both proxies for real. The 403 has its own log `route` and status, so it's easy to spot.                |
| A per-request `McpServer` plus registering 25 tools is slow                                                                                                                                           | Low    | Task 2 measures the median time of 100 `tools/list` calls in-process and records it in todo. Nothing is optimized unless it exceeds 20 ms.                                        |
| Rate-limit maps grow without bound under an IP flood                                                                                                                                                  | Med    | Key cap with eviction, tested in Task 5.                                                                                                                                          |
| Adding `ping()` to `VaultStore` breaks the key-vault guarantees                                                                                                                                       | Low    | Contract suite on both stores, plus the existing leak-guard and boundary tests, all rerun in Task 8.                                                                              |
| The manual smoke needs a DCM key that resets daily                                                                                                                                                    | Low    | Ask the user for that day's key when the smoke test starts. It's passed through env only.                                                                                         |

## Parallelization

- Task 7 (config) and Tasks 8–9 (ping, health) only need Task 2's `createHttpApp` shape, so they can run alongside Tasks 3–6.
- Task 10 can also run in parallel, but it touches `app.ts` too: merge it after Task 4 to avoid conflicts in the middleware order.
- Tasks 11–13 are sequential.
- `portal-api` can start its spec now, because its only contract with this module is `apiRouter?: Router`, mounted at `/api`, behind the same header, Host and Origin guards.

## Open Questions

None.
