# Spec: xbit-mcp-server (DCM API, read-only v1)

Status: **Approved 2026-11-13. v1 implemented.**
Source API: `dcm-api-v1-openapi.yaml` (DCM API v1.0.4, OpenAPI 3.0.0). This was a design input only and is **not part of the project**. The GET operations needed at runtime and in tests are captured in Appendix A.

## Assumptions

1. The server wraps the **DCM API** (digital forensics case management) described in the DCM OpenAPI file (design input only; see Appendix A). "xBit" is the product/vendor name; DCM is that product's API.
2. **v1 is read-only.** Only GET operations are exposed; no POST/PUT/DELETE code ships, not even behind a flag.
3. One server instance = one DCM deployment + one API key, set through env vars in the MCP client config.
4. The `Filters` query object (`ApiFilterParams`) is sent as plain query keys, e.g. `?start=0&length=10&sort-by=id&sort-direction=asc`. _(Confirmed.)_
5. The API is called over HTTPS. The spec has no `servers` entry, so the base URL always comes from config.
6. Users run Node ≥ 22.12 (Node 20 is EOL, and Vitest 5 requires 22.12+). The local dev machine has v26.

## Objective

Let an MCP client (Claude Code, Claude Desktop, or any MCP host) answer questions about DCM data in natural language. For example: "what evidence is in case 2026-CF-0142?", "show the chain of custody for evidence item 88", "which memos were added to this case?", "what forensic tools are registered?". The LLM gets accurate structured data and cannot change anything in the system of record.

**Users:** forensic examiners, lab managers and investigators who already have a DCM account and an API key.

**Why read-only first:** DCM holds legally significant records (evidence, chain of custody). Reads are safe to give to an LLM. Writes need their own spec covering confirmation UX and audit behavior.

### User stories / acceptance

- As an examiner, I can ask for my cases and get a paginated list, then drill into one case by its **case id** or resolve a **case number** to its case. There is no free-text search: finding a case means looking it up by id or number, or paging through lists. _(Confirmed acceptable.)_
- As an examiner, I can list a case's evidence, memos and expenses, and fetch any single record by id.
- As an examiner, I can see chain-of-custody records and resolve their type/reason codes to labels.
- As a lab manager, I can list forensic tools, assets, grants, agencies, users and roles.
- As an admin, I can query the API audit log by method, URL or user.
- Bad config (missing key, wrong URL, 401) produces one clear, actionable error message. It never crashes the server and never prints the key.

## Tech Stack

- TypeScript 7.x, `strict`, ESM (`"type": "module"`), target Node ≥ 22.12
- `@modelcontextprotocol/sdk` (latest 1.x): `McpServer` + `StdioServerTransport`
- `zod` for tool input schemas
- Native `fetch` (no axios)
- Dev: `typescript`, `tsx`, `vitest`, `@types/node`, `prettier`

## Configuration

| Env var          | Required | Description                                            |
| ---------------- | -------- | ------------------------------------------------------ |
| `DCM_BASE_URL`   | yes      | e.g. `https://dcm.example.org` (no trailing `/api/v1`) |
| `DCM_API_KEY`    | yes      | Sent as the `api-key` header                           |
| `DCM_TIMEOUT_MS` | no       | Per-request timeout, default `30000`                   |

The server checks config at startup. If something is missing it logs to **stderr** (stdout carries the stdio protocol) and exits non-zero.

## Tool Catalogue (curated, 25 tools)

### Case id vs case number

These are two different things. Tool inputs and descriptions must never mix them up.

- **Case id:** DCM's internal numeric key, an **integer only**. Every case-scoped endpoint uses it (`/case/{id}`, `/memo/case/{id}`, `/expense/case/{id}`). In tool inputs it is always named `caseId` and is a `z.number().int().positive()`.
- **Case number:** the human-facing reference (letters, numbers and symbols, e.g. `2026-CF-0142`). Only `getCaseByCaseNumber` accepts it. In tool inputs it is always named `caseNumber` and is a string.
- When the user gives a case number, the LLM calls `xbit_find_case_by_number` first, then uses the returned id in other tools. The descriptions of the `caseId`-taking tools say so explicitly.

All tools are prefixed `xbit_` (env vars keep the `DCM_` prefix because they configure the DCM API), carry the `readOnlyHint: true` annotation, and return the API's JSON as text content (pretty-printed, truncated with a notice if it exceeds ~100 KB).

List tools share these pagination inputs: `start` (int ≥ 0, default 0), `length` (int 1–100, default 25), `sortBy` (string, default `id`), `sortDirection` (`asc` | `desc`).

| Tool                         | Inputs (beyond pagination)                                                                                                              | API operation(s)                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `xbit_whoami`                | —                                                                                                                                       | `getMe`                                         |
| `xbit_list_cases`            | `fullResponse?`                                                                                                                         | `getCases`                                      |
| `xbit_get_case`              | `caseId` (int), `fullResponse?`                                                                                                         | `getCaseById`                                   |
| `xbit_find_case_by_number`   | `caseNumber` (non-empty string, URL-encoded into the path)                                                                              | `getCaseByCaseNumber`                           |
| `xbit_list_evidence`         | `fullResponse?`                                                                                                                         | `getEvidences`                                  |
| `xbit_get_evidence`          | `id`, `fullResponse?`                                                                                                                   | `getEvidenceById`                               |
| `xbit_list_chain_of_custody` | —                                                                                                                                       | `getChainOfCustodies`                           |
| `xbit_get_chain_of_custody`  | `id`                                                                                                                                    | `getCocById`                                    |
| `xbit_list_memos`            | `caseId?` (int)                                                                                                                         | `getMemos` / `getMemosByCaseId`                 |
| `xbit_get_memo`              | `id`                                                                                                                                    | `getMemoById`                                   |
| `xbit_list_expenses`         | `caseId?` (int)                                                                                                                         | `getExpenses` / `getExpenseByCaseId`            |
| `xbit_get_expense`           | `id`                                                                                                                                    | `getExpenseById`                                |
| `xbit_list_forensic_tools`   | —                                                                                                                                       | `getForensicTools`                              |
| `xbit_get_forensic_tool`     | `id`                                                                                                                                    | `getForensicToolById`                           |
| `xbit_list_assets`           | —                                                                                                                                       | `getAssets`                                     |
| `xbit_get_asset`             | `id`                                                                                                                                    | `getAssetById`                                  |
| `xbit_list_grants`           | —                                                                                                                                       | `getGovernmentGrants`                           |
| `xbit_get_grant`             | `id`                                                                                                                                    | `getGovernmentGrantById`                        |
| `xbit_list_agencies`         | —                                                                                                                                       | `getAgencies`                                   |
| `xbit_get_agency`            | `id`                                                                                                                                    | `getAgencyById`                                 |
| `xbit_list_users`            | `roleId?`                                                                                                                               | `getUsers` / `getUserByRoleId`                  |
| `xbit_get_user`              | `id`                                                                                                                                    | `getUserById`                                   |
| `xbit_list_logs`             | `method?`, `url?`, `userId?`                                                                                                            | `getLogs`                                       |
| `xbit_get_lookup`            | `kind` (enum, below) + pagination where supported (default `length` 100)                                                                | 19 lookup endpoints                             |
| `xbit_get_form_schema`       | `form` (`case`\|`evidence`\|`coc_intake`\|`coc_exchange`\|`coc_disposal`), `evidenceTypeId?` (required for `evidence`), `onlyRequired?` | `getCaseForm`, `getEvidenceForm`, `getCoc*Form` |

`xbit_get_lookup.kind` values: `agency_states`, `case_types`, `case_permissions`, `evidence_types`, `coc_intake_reasons`, `coc_intake_types`, `coc_exchange_reasons`, `coc_exchange_types`, `coc_disposal_reasons`, `coc_disposal_types`, `expense_types`, `expense_departments`, `expense_consumables`, `expense_labors`, `memo_types`, `exam_results`, `forensic_software`, `groups`, `roles`.

Coverage: 23 entity tools map to 26 operations, `xbit_get_lookup` maps to 19, and `xbit_get_form_schema` maps to 5. All 50 GET operations are reachable.

### Error mapping

| HTTP                    | Tool result (`isError: true`)                                          |
| ----------------------- | ---------------------------------------------------------------------- |
| 401                     | "DCM rejected the API key (401). Check DCM_API_KEY."                   |
| 403                     | "Your DCM user lacks permission for this record (403)."                |
| 404                     | "No <entity> with <id> found (404)."                                   |
| 406                     | (evidence form) "Evidence type <id> does not support a form (406)."    |
| 5xx / network / timeout | Short message with status and the request path. No key, no full stack. |

## Commands

```
Install:   npm install
Build:     npm run build          # tsc -p tsconfig.build.json → dist/
Dev:       npm run dev            # tsx src/index.ts (stdio)
Test:      npm test               # vitest run
Watch:     npm run test:watch     # vitest
Typecheck: npm run typecheck      # tsc --noEmit
Format:    npm run format         # prettier --write .
Inspect:   npx @modelcontextprotocol/inspector node dist/index.js
```

Client config (Claude Code):

```
claude mcp add xbit --scope user -- node --env-file=$HOME/.config/xbit-mcp/.env /abs/path/dist/index.js
```

The URL and key live only in a `chmod 600` env file outside the project, which Node loads into the server process. They never go in the client config, Claude's shell environment or the conversation (see README).

## Project Structure

```
src/
  index.ts            → entrypoint: load config, build server, connect stdio
  config.ts           → env parsing/validation (zod)
  dcm-client.ts       → typed fetch wrapper: base URL, api-key header, query serialization, timeout, error mapping
  server.ts           → createServer(client): McpServer with all tools registered
  tools/
    shared.ts         → pagination schema, result/err helpers, truncation
    cases.ts          → whoami, cases
    evidence.ts       → evidence, chain-of-custody
    records.ts        → memos, expenses
    admin.ts          → users, agencies, assets, grants, forensic tools, logs
    lookups.ts        → xbit_get_lookup, xbit_get_form_schema
tests/
  dcm-client.test.ts  → unit: query serialization, headers, error mapping, timeout
  tools.test.ts       → integration: in-memory MCP client ↔ server with stubbed fetch
  fixtures/           → sample JSON responses + dcm-get-operations.ts (Appendix A as data)
dist/                 → build output (gitignored)
SPEC.md
```

## Code Style

Prettier defaults (2-space, double quotes, semicolons, trailing commas). kebab-case filenames, camelCase identifiers, snake_case tool names with the `xbit_` prefix. Every tool has a one-sentence description written for the LLM: what it returns and when to use it.

```ts
// src/tools/evidence.ts
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DcmClient } from "../dcm-client.js";
import { pagination, toResult } from "./shared.js";

export function registerEvidenceTools(server: McpServer, dcm: DcmClient) {
  server.registerTool(
    "xbit_get_evidence",
    {
      title: "Get evidence item",
      description:
        "Fetch one evidence item by numeric id. Set fullResponse to include custom fields.",
      inputSchema: {
        id: z.number().int().positive(),
        fullResponse: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ id, fullResponse }) =>
      toResult(() =>
        dcm.get(`/api/v1/evidence/${id}`, { "full-response": fullResponse }),
      ),
  );
}
```

Rules: no `any`. The client is injected (no module-level singletons) so tests can stub it. Never write to stdout except through the transport.

## Testing Strategy

- **Framework:** Vitest.
- **Unit (`dcm-client.test.ts`):** query serialization (pagination keys renamed to `sort-by` / `sort-direction`, undefined values dropped, booleans as `true`/`false`); `api-key` header set; each HTTP error code maps to the right message; timeout aborts; the API key never shows up in error text.
- **Integration (`tools.test.ts`):** connect a real `Client` to `createServer(stubClient)` over `InMemoryTransport`, then check that `listTools` returns exactly the catalogued tools, each with `readOnlyHint`. Each tool must call the expected path and query, and invalid input must be rejected: `xbit_get_case` / `xbit_list_memos` / `xbit_list_expenses` refuse a non-integer `caseId` such as `"2026-CF-0142"`. `xbit_find_case_by_number` with a case number such as `2026/01-A#7` must call `/api/v1/case/by-case-number/2026%2F01-A%237`.
- **Guard test:** the stub client records HTTP methods, and the test asserts that only `GET` was ever issued.
- **Manual smoke:** MCP Inspector against the DCM sandbox. The sandbox key resets daily, so you supply that day's key through env at run time. It is never written to a file in the repo.
- **Coverage target:** ≥ 90% lines on `dcm-client.ts` and `tools/`.

## Boundaries

- **Always:** use GET only. Validate every input with zod. Keep the API key out of logs and errors. Run `npm run typecheck && npm test` before calling a task done. Keep tool descriptions accurate to the DCM API behavior recorded in this spec.
- **Ask first:** adding any write/delete tool, any dependency beyond the stack above, switching to HTTP transport, or hitting a real DCM instance.
- **Never:** log the DCM base URL, commit or hard-code API keys or `.env` files, commit `dcm-api-v1-openapi.yaml` (it's gitignored), log request headers, call non-GET methods, or print to stdout outside the MCP transport.

## Success Criteria

1. `npm run build`, `npm run typecheck` and `npm test` all pass with no errors.
2. `listTools` returns exactly the 25 catalogued tools, all `readOnlyHint: true`.
3. The guard test shows that no tool can issue a non-GET request.
4. All 50 GET operations in Appendix A can be reached through some tool (a test asserts the path mapping against `tests/fixtures/dcm-get-operations.ts`).
5. With that day's sandbox key, `xbit_whoami`, `xbit_list_cases`, `xbit_find_case_by_number` and `xbit_get_case` return real data in MCP Inspector and in Claude Code.
6. A missing env var makes the server exit non-zero with a clear stderr message. A bad key returns the 401 message as a tool error, and the server keeps running.

## Resolved Questions

1. **Filter serialization:** plain query keys (`?start=0&length=10`).
2. **Search:** no search; lookup by id or number plus pagination is fine.
3. **Case number vs case id:** the case number is a free-form string used only by the by-case-number lookup. The case id is an integer used by every other case endpoint. They get separate tools and separate inputs.
4. **Test instance:** a sandbox exists, and its API key resets daily. The manual smoke test uses that day's key, supplied through env.
5. **Naming:** the package stays `xbit-mcp-server`, and the tool prefix is `xbit_`.

## Open Questions

None.

## Appendix A: DCM GET operations (50)

Taken from `dcm-api-v1-openapi.yaml` on 2026-11-13. This table is now the source of truth for the coverage test. If the DCM API changes, update this table and the fixture together.

| operationId               | Path                                        |
| ------------------------- | ------------------------------------------- |
| `getAgencies`             | `/api/v1/agency`                            |
| `getAgencyById`           | `/api/v1/agency/{id}`                       |
| `getStates`               | `/api/v1/agency/state`                      |
| `getAssets`               | `/api/v1/asset`                             |
| `getAssetById`            | `/api/v1/asset/{id}`                        |
| `getGovernmentGrants`     | `/api/v1/grant`                             |
| `getGovernmentGrantById`  | `/api/v1/grant/{id}`                        |
| `getCases`                | `/api/v1/case`                              |
| `getCaseTypes`            | `/api/v1/case/type`                         |
| `getCasePermissions`      | `/api/v1/case/permission`                   |
| `getCaseById`             | `/api/v1/case/{id}`                         |
| `getCaseByCaseNumber`     | `/api/v1/case/by-case-number/{case-number}` |
| `getCocIntakeReasons`     | `/api/v1/chain-of-custody/intake/reason`    |
| `getCocIntakeTypes`       | `/api/v1/chain-of-custody/intake/type`      |
| `getCocDisposalReasons`   | `/api/v1/chain-of-custody/disposal/reason`  |
| `getCocDisposalTypes`     | `/api/v1/chain-of-custody/disposal/type`    |
| `getCocExchangeReasons`   | `/api/v1/chain-of-custody/exchange/reason`  |
| `getCocExchangeTypes`     | `/api/v1/chain-of-custody/exchange/type`    |
| `getChainOfCustodies`     | `/api/v1/chain-of-custody`                  |
| `getCocById`              | `/api/v1/chain-of-custody/{id}`             |
| `getEvidences`            | `/api/v1/evidence`                          |
| `getEvidenceType`         | `/api/v1/evidence/type`                     |
| `getEvidenceById`         | `/api/v1/evidence/{id}`                     |
| `getExpenses`             | `/api/v1/expense`                           |
| `getExpenseTypes`         | `/api/v1/expense/type`                      |
| `getExpenseDepartments`   | `/api/v1/expense/department`                |
| `getExpenseConsumables`   | `/api/v1/expense/consumable`                |
| `getExpenseLabors`        | `/api/v1/expense/labor`                     |
| `getExpenseById`          | `/api/v1/expense/{id}`                      |
| `getExpenseByCaseId`      | `/api/v1/expense/case/{id}`                 |
| `getExamResultList`       | `/api/v1/forensic-tool/exam-result`         |
| `getForensicSoftwareList` | `/api/v1/forensic-tool/forensic-software`   |
| `getForensicTools`        | `/api/v1/forensic-tool`                     |
| `getForensicToolById`     | `/api/v1/forensic-tool/{id}`                |
| `getCaseForm`             | `/api/v1/case/form`                         |
| `getEvidenceForm`         | `/api/v1/evidence/form/{id}`                |
| `getCocIntakeForm`        | `/api/v1/chain-of-custody/intake/form`      |
| `getCocExchangeForm`      | `/api/v1/chain-of-custody/exchange/form`    |
| `getCocDisposalForm`      | `/api/v1/chain-of-custody/disposal/form`    |
| `getMemos`                | `/api/v1/memo`                              |
| `getMemoTypes`            | `/api/v1/memo/type`                         |
| `getMemoById`             | `/api/v1/memo/{id}`                         |
| `getMemosByCaseId`        | `/api/v1/memo/case/{id}`                    |
| `getLogs`                 | `/api/v1/log`                               |
| `getGroups`               | `/api/v1/group`                             |
| `getRoles`                | `/api/v1/role`                              |
| `getUsers`                | `/api/v1/user`                              |
| `getUserById`             | `/api/v1/user/{id}`                         |
| `getUserByRoleId`         | `/api/v1/user/by-role/{id}`                 |
| `getMe`                   | `/api/v1/me`                                |
