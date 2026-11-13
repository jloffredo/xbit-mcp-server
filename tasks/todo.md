# Tasks: xbit-mcp-server

Spec: [`SPEC.md`](../SPEC.md) · Plan: [`plan.md`](plan.md)

Standard verify for every task: `npm run typecheck && npm test` (plus `npm run build` once Task 3 lands).

---

## Phase 1: Foundation

- [x] **Task 1: Scaffold the TypeScript project and validate config** (S)
  - Description: Convert `package.json` to ESM with scripts for build, dev, test, test:watch, typecheck and format, plus `engines.node >=22.12`. Run `git init`. Add `tsconfig.json` (strict, NodeNext, `outDir: dist`), `vitest.config.ts`, `.prettierrc`, and `.gitignore` (`node_modules`, `dist`, `.env*`, `coverage`, `.idea/workspace.xml`, `dcm-api-v1-openapi.yaml`). Install `@modelcontextprotocol/sdk` and `zod` (at the SDK's peer range), and dev deps `typescript`, `tsx`, `vitest`, `@vitest/coverage-v8`, `@types/node`, `prettier`. Implement `src/config.ts`: `loadConfig(env)` validates `DCM_BASE_URL` (URL, trailing slash stripped), `DCM_API_KEY` (non-empty) and `DCM_TIMEOUT_MS` (positive int, default 30000).
  - Acceptance:
    - `loadConfig` returns a typed config for valid env and throws a message naming each missing or invalid var.
    - The error message never contains the `DCM_API_KEY` value.
    - `npm run typecheck` and `npm test` both run cleanly.
    - `git status` doesn't list `dcm-api-v1-openapi.yaml`. The first commit contains SPEC.md, tasks/ and the scaffold.
  - Verify: `npm test -- tests/config.test.ts`; `npm run typecheck`; `git status --ignored` shows the yaml as ignored
  - Files: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.prettierrc`, `src/config.ts`, `tests/config.test.ts`
  - Depends on: none

- [x] **Task 2: DCM HTTP client** (S)
  - Description: Write `src/dcm-client.ts` with `DcmClient` (injected `fetch`), whose only public method is `get(path, query?)`. It sets the `api-key` and `accept: application/json` headers, serializes the query as plain keys (drops undefined values, sends booleans as `true`/`false`), applies the timeout via `AbortSignal.timeout`, and parses JSON. Non-2xx responses throw `DcmHttpError { status, path }`. Network errors and timeouts throw `DcmNetworkError`.
  - Acceptance:
    - `get("/api/v1/case", { start: 0, length: 10, "sort-by": "id" })` requests `{base}/api/v1/case?start=0&length=10&sort-by=id` with method `GET` and the `api-key` header.
    - 401/403/404/406/500 each throw `DcmHttpError` with the right status. A timeout throws `DcmNetworkError`.
    - No error's `message` or `toString()` contains the API key.
  - Verify: `npm test -- tests/dcm-client.test.ts`
  - Files: `src/dcm-client.ts`, `tests/dcm-client.test.ts`
  - Depends on: 1

- [x] **Task 3: Server skeleton, stdio entrypoint, and `xbit_whoami` end to end** (M)
  - Description: Write `src/tools/shared.ts` with the pagination zod shape (start ≥ 0 default 0, length 1–100 default 25, sortBy, sortDirection), `toApiQuery()` for camelCase-to-API key mapping, `toResult(fn, ctx)` for error mapping per the SPEC table plus ~100 KB truncation, and the `READ_ONLY` annotations constant. Write `src/server.ts` with `createServer(dcm)` and `src/tools/cases.ts` with `xbit_whoami` → `/api/v1/me`. `src/index.ts` loads config (on failure: stderr message, `process.exit(1)`), then builds the client and server and connects `StdioServerTransport`. `tests/helpers.ts` provides a stub fetch that records requests and returns canned JSON or a status, plus `connect()`, which links an MCP `Client` to the server over `InMemoryTransport`. Check the installed SDK's exported API before writing any of this.
  - Acceptance:
    - Calling `xbit_whoami` through the in-memory client returns the stubbed `/api/v1/me` JSON. A stubbed 401 returns `isError: true` with the 401 message.
    - `npm run build` produces `dist/index.js`. Running it with no env exits 1 with a clear stderr message and writes nothing to stdout.
    - `listTools` shows `xbit_whoami` with `readOnlyHint: true`.
  - Verify: `npm test`; `npm run build && node dist/index.js; echo $?` (expect 1); `npx @modelcontextprotocol/inspector node dist/index.js` (manual)
  - Files: `src/tools/shared.ts`, `src/tools/cases.ts`, `src/server.ts`, `src/index.ts`, `tests/helpers.ts`, `tests/tools.cases.test.ts`
  - Depends on: 2

### Checkpoint A: Foundation

- [ ] `npm run build && npm run typecheck && npm test` pass
- [ ] Inspector lists and runs `xbit_whoami` (sandbox, using that day's key, if available)
- [ ] Review with human before proceeding

---

## Phase 2: Case-centric slices

- [x] **Task 4: Case tools** (S)
  - Description: In `src/tools/cases.ts`, add `xbit_list_cases` (pagination + `fullResponse?` → `/api/v1/case`), `xbit_get_case` (`caseId` int + `fullResponse?` → `/api/v1/case/{caseId}`), and `xbit_find_case_by_number` (`caseNumber` non-empty string → `/api/v1/case/by-case-number/{encodeURIComponent(caseNumber)}`). The descriptions explain the difference between case id and case number.
  - Acceptance:
    - Each tool requests the expected path and query (e.g. `fullResponse: true` → `full-response=true`).
    - `xbit_find_case_by_number({ caseNumber: "2026/01-A#7" })` requests `/api/v1/case/by-case-number/2026%2F01-A%237`.
    - `xbit_get_case({ caseId: "2026-CF-0142" })` is rejected. A stubbed 404 or 403 gives the matching error text.
  - Verify: `npm test -- tests/tools.cases.test.ts`
  - Files: `src/tools/cases.ts`, `tests/tools.cases.test.ts`
  - Depends on: 3

- [x] **Task 5: Evidence and chain-of-custody tools** (S)
  - Description: Create `src/tools/evidence.ts` with `xbit_list_evidence` (pagination + `fullResponse?`), `xbit_get_evidence` (`id` + `fullResponse?`), `xbit_list_chain_of_custody` (pagination) and `xbit_get_chain_of_custody` (`id`). Register them in `server.ts`.
  - Acceptance:
    - The four tools request `/api/v1/evidence`, `/api/v1/evidence/{id}`, `/api/v1/chain-of-custody` and `/api/v1/chain-of-custody/{id}` with the correct query.
    - Non-integer ids are rejected. A 404 names the entity ("evidence item", "chain-of-custody record").
  - Verify: `npm test -- tests/tools.evidence.test.ts`
  - Files: `src/tools/evidence.ts`, `src/server.ts`, `tests/tools.evidence.test.ts`
  - Depends on: 3

- [x] **Task 6: Memo and expense tools** (S)
  - Description: Create `src/tools/records.ts` with `xbit_list_memos` (pagination + `caseId?`), `xbit_get_memo` (`id`), `xbit_list_expenses` (pagination + `caseId?`) and `xbit_get_expense` (`id`). When a `caseId` is given, route to `/api/v1/memo/case/{caseId}` or `/api/v1/expense/case/{caseId}`. Those endpoints take no pagination, so the description says the pagination inputs are ignored there. Register in `server.ts`.
  - Acceptance:
    - With no `caseId`, `/api/v1/memo?start=…` is requested. With `caseId: 12`, `/api/v1/memo/case/12` is requested and no pagination query is sent. Same for expenses.
    - `caseId: "2026-CF-0142"` is rejected.
    - Tool descriptions tell the LLM to resolve a case number through `xbit_find_case_by_number` first.
  - Verify: `npm test -- tests/tools.records.test.ts`
  - Files: `src/tools/records.ts`, `src/server.ts`, `tests/tools.records.test.ts`
  - Depends on: 3

### Checkpoint B: Case workflows

- [ ] All tests pass, typecheck clean
- [ ] Sandbox (using that day's key): case number → `xbit_find_case_by_number` → `xbit_get_case` → `xbit_list_memos({caseId})` works in Inspector
- [ ] Review with human before proceeding

---

## Phase 3: Remaining coverage

- [x] **Task 7: Admin and inventory tools** (M)
  - Description: Create `src/tools/admin.ts` with `xbit_list_users` (pagination + `roleId?` → `/api/v1/user/by-role/{roleId}`, which also takes pagination), `xbit_get_user`, `xbit_list_agencies`, `xbit_get_agency`, `xbit_list_assets`, `xbit_get_asset`, `xbit_list_grants`, `xbit_get_grant`, `xbit_list_forensic_tools`, `xbit_get_forensic_tool`, and `xbit_list_logs` (pagination + `method?`, `url?`, `userId?` → `method`, `url`, `user-id`). Register in `server.ts`.
  - Acceptance:
    - Each of the 11 tools requests its expected path and query. This is tested in a table (one parametrized test).
    - `xbit_list_users({ roleId: 3, length: 5 })` requests `/api/v1/user/by-role/3?start=0&length=5&…`.
    - `xbit_list_logs({ userId: "7" })` sends `user-id=7`.
  - Verify: `npm test -- tests/tools.admin.test.ts`
  - Files: `src/tools/admin.ts`, `src/server.ts`, `tests/tools.admin.test.ts`
  - Depends on: 3

- [x] **Task 8: Lookup and form-schema tools** (S)
  - Description: Create `src/tools/lookups.ts` with a `LOOKUPS` const map (19 kinds → `{ path, paginated }`, per SPEC) and a `FORMS` map (5 forms). `xbit_get_lookup({ kind, ...pagination })` sends pagination only for paginated kinds. `xbit_get_form_schema({ form, evidenceTypeId?, onlyRequired? })` requires `evidenceTypeId` when `form` is `evidence` (`/api/v1/evidence/form/{id}`) and maps a 406 to the spec message. Register in `server.ts`.
  - Acceptance:
    - Each of the 19 kinds and 5 forms requests its expected path. This is a table test.
    - `form: "evidence"` without `evidenceTypeId` returns `isError` with a clear message. `onlyRequired: true` sends `only-required=true`.
    - A bad `kind` is rejected by the enum.
  - Verify: `npm test -- tests/tools.lookups.test.ts`
  - Files: `src/tools/lookups.ts`, `src/server.ts`, `tests/tools.lookups.test.ts`
  - Depends on: 3

- [x] **Task 9: Catalogue guarantees** (S)
  - Description: Add `tests/catalogue.test.ts`, which checks:
    - `listTools` returns exactly the 25 SPEC tool names, every one with `readOnlyHint: true` and a non-empty description.
    - **GET-only guard:** after calling every tool with valid sample args, the stub fetch has seen only `GET`.
    - **Coverage:** every GET path in `tests/fixtures/dcm-get-operations.ts` (the 50 rows of SPEC.md Appendix A) matches at least one path requested during the sweep (with path params as wildcards).
    - **Truncation:** a stubbed huge response is cut down and carries the paging notice.
  - Acceptance: all four checks pass, and coverage is ≥ 90% lines on `src/dcm-client.ts` and `src/tools/` (`npm test -- --coverage`).
  - Verify: `npm test -- --coverage`
  - Files: `tests/catalogue.test.ts`, `tests/fixtures/dcm-get-operations.ts`
  - Depends on: 4, 5, 6, 7, 8

### Checkpoint C: Feature-complete

- [ ] SPEC success criteria 1–4 pass
- [ ] Coverage threshold met
- [ ] Review with human before proceeding

---

## Phase 4: Ship

- [ ] **Task 10: README and sandbox smoke test** (XS)
  - Description: Write `README.md`: what the server does (read-only), env vars, build and run steps, `claude mcp add` and Claude Desktop config snippets, the tool catalogue table, the case id vs case number note, and how to smoke-test against the sandbox with that day's key. Then run the smoke test with the human.
  - Acceptance:
    - Following the README from a clean checkout gets a working server.
    - SPEC criterion 5: `xbit_whoami`, `xbit_list_cases`, `xbit_find_case_by_number` and `xbit_get_case` return real sandbox data in Inspector and Claude Code.
    - SPEC criterion 6: a bad key gives the 401 tool error and the server stays up.
  - Verify: manual, with the human, using that day's sandbox key
  - Files: `README.md`
  - Depends on: 9

### Checkpoint D: Done

- [ ] All SPEC success criteria met
- [ ] Ready for review
