# Implementation Plan: xbit-mcp-server (DCM API, read-only v1)

Spec: [`SPEC.md`](../SPEC.md) (approved 2026-11-13). Task checklist: [`tasks/todo.md`](todo.md).

## Overview

Build a TypeScript MCP server on stdio that exposes 25 curated, read-only `xbit_*` tools over the DCM API's 50 GET operations. The work goes bottom-up through a thin foundation (config → HTTP client → server + first tool, end to end), then adds tools one domain at a time as vertical slices. Each slice comes with its own integration tests, and the work finishes with catalogue-wide guarantees and docs.

## Dependency Graph

```
config.ts ──┐
            ├── index.ts (stdio entrypoint)
dcm-client.ts ──┬── tools/shared.ts ──┬── tools/cases.ts     (whoami, cases)
                │                     ├── tools/evidence.ts  (evidence, CoC)
                │                     ├── tools/records.ts   (memos, expenses)
                │                     ├── tools/admin.ts     (users, agencies, assets, grants, forensic tools, logs)
                │                     └── tools/lookups.ts   (lookup, form schema)
                └── server.ts (createServer: registers all tool modules)
tests/helpers.ts (stub fetch + in-memory MCP client) ── every integration test
```

After Task 3, Tasks 4–8 depend only on `shared.ts`, `server.ts` and the test helpers, so they're independent of each other (see Parallelization).

## Architecture Decisions

- **Read-only by construction.** `DcmClient` has exactly one public method, `get(path, query?)`, so no code path can send POST/PUT/DELETE. A guard test also asserts that the stubbed `fetch` only ever sees `GET`.
- **Dependency injection.** `new DcmClient({ baseUrl, apiKey, timeoutMs, fetch })` and `createServer(client)`. Tests pass a stub `fetch`, with no network mocking library and no module singletons.
- **Query serialization in one place.** `DcmClient` builds plain query keys (confirmed `?start=0&length=10`). Undefined values are dropped and booleans become `true`/`false`. Tool code maps camelCase inputs to API keys (`sortBy` → `sort-by`, `fullResponse` → `full-response`, `userId` → `user-id`) through one helper in `shared.ts`.
- **Errors as values.** The client throws `DcmHttpError { status, path }`. `toResult(fn, ctx)` in `shared.ts` turns it into an MCP `isError` result using the spec's error table, with the entity name and id for 404s. Network errors and timeouts (`AbortSignal.timeout`) map to a short message. The API key is never interpolated anywhere.
- **Case id vs case number.** `caseId` is always `z.number().int().positive()`. `caseNumber` is a non-empty string, used only by `xbit_find_case_by_number` and passed through `encodeURIComponent`. Descriptions of `caseId` tools tell the LLM to resolve case numbers first.
- **Lookups as a table.** `lookups.ts` holds a `const` map `kind → { path, paginated }` for the 19 lookup endpoints and `form → path` for the 5 forms. `xbit_get_lookup` uses a `z.enum` built from the map keys, so adding a lookup means adding one line.
- **Responses passed through.** Tools return the API JSON as pretty-printed text without reshaping. Several response schemas are loose or missing (e.g. `getLogs`, `getRoles`), so reshaping would be guesswork. Output over ~100 KB is truncated with a notice telling the LLM to page with `start`/`length`.
- **Stdout is the protocol.** Diagnostics go only to `console.error`. Config validation failures exit non-zero before the transport connects.
- **ESM + NodeNext.** `"type": "module"`, `module`/`moduleResolution: NodeNext`, `.js` suffixes in relative imports (required by the MCP SDK's ESM exports).

## Task List

Details for each task (acceptance criteria, verification, files) are in [`todo.md`](todo.md).

### Phase 1: Foundation

- [x] Task 1: Scaffold the TypeScript project and validate config
- [x] Task 2: DCM HTTP client (GET-only, query serialization, errors, timeout)
- [x] Task 3: Server skeleton, stdio entrypoint, and `xbit_whoami` end to end

### Checkpoint A: Foundation

- [ ] `npm run build && npm run typecheck && npm test` all pass
- [ ] MCP Inspector lists `xbit_whoami`. Optional sandbox call with that day's key
- [ ] Human review before adding domains

### Phase 2: Case-centric slices

- [x] Task 4: Case tools (`xbit_list_cases`, `xbit_get_case`, `xbit_find_case_by_number`)
- [x] Task 5: Evidence and chain-of-custody tools
- [x] Task 6: Memo and expense tools (with `caseId` routing)

### Checkpoint B: Case workflows

- [ ] All tests pass
- [ ] With sandbox: case number → case → memos/expenses works in Inspector
- [ ] Human review

### Phase 3: Remaining coverage

- [x] Task 7: Admin and inventory tools (users, agencies, assets, grants, forensic tools, logs)
- [x] Task 8: `xbit_get_lookup` and `xbit_get_form_schema`
- [ ] Task 9: Catalogue guarantees (exactly 25 tools, readOnlyHint, all 50 GET ops covered, GET-only guard, truncation)

### Checkpoint C: Feature-complete

- [ ] Coverage ≥ 90% on `dcm-client.ts` and `tools/`
- [ ] Success criteria 1–4 from SPEC.md pass

### Phase 4: Ship

- [ ] Task 10: README and client setup, then sandbox smoke test

### Checkpoint D: Done

- [ ] All six SPEC.md success criteria met (5 and 6 checked manually on the sandbox)
- [ ] Ready for review

## Parallelization

- **Sequential:** Tasks 1 → 2 → 3, because each one defines contracts the next uses.
- **Parallel-safe after Checkpoint A:** Tasks 4, 5, 6, 7 and 8 touch separate `tools/*.ts` and test files. They only share `server.ts`, where each adds one `register…Tools(server, dcm)` line, so merge conflicts there are trivial.
- **Last:** Task 9 needs every tool registered. Task 10 needs the finished catalogue.

## Risks and Mitigations

| Risk                                                                                                   | Impact | Mitigation                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| MCP SDK API drift (`registerTool` signature, zod v3 vs v4 peer dependency)                             | High   | Task 1 installs the SDK first and pins zod to the SDK's peer range. Task 3 checks against the installed SDK's types/README before writing tools (fail fast). |
| The OpenAPI design input disagrees with reality (case number typed as integer; loose response schemas) | Med    | Follow the confirmed behavior (string case number) and pass responses through unchanged. Check in the sandbox at each checkpoint.                            |
| Large list responses flood the LLM context                                                             | Med    | Default `length` 25, max 100, plus ~100 KB truncation with a paging hint.                                                                                    |
| Sandbox key resets daily                                                                               | Low    | Smoke tests read `DCM_API_KEY` from the shell env, set fresh each day. Never stored in the repo.                                                             |
| `full-response` / `only-required` semantics undocumented                                               | Low    | Expose them as optional booleans passed straight through. Descriptions say only what the spec records.                                                       |
| Key leaks into errors or logs                                                                          | High   | `DcmHttpError` holds only status + path. A unit test asserts the key string never appears in any error message.                                              |

## Open Questions

None.

### Resolved

- **OpenAPI file:** it's a design input only and is not part of the project (gitignored). The 50 GET operations are captured in SPEC.md Appendix A, and Task 9 uses a hand-maintained fixture built from that table. No `yaml` dependency is needed.
- **Git:** run `git init` in Task 1, then commit the spec, the plan and each completed task.
