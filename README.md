# xbit-mcp-server

A **read-only** [Model Context Protocol](https://modelcontextprotocol.io) server for the DCM (xbit) digital forensics case management API. It lets Claude and other MCP clients look up cases, evidence, chain of custody, memos, expenses, forensic tools, users and audit logs, and it **cannot change anything** in DCM.

- 25 curated `xbit_*` tools covering all 50 GET operations of DCM API v1.0.4
- Every tool is annotated `readOnlyHint: true`. The HTTP client has no method other than `get`, and a test asserts that only `GET` requests are ever issued
- stdio transport; one DCM instance and one API key per server process

See [`SPEC.md`](SPEC.md) for the full specification.

## Requirements

- Node.js **22.12** or newer
- A DCM account with an API key

## Setup

```sh
npm install
npm run build
```

### Configuration

| Variable         | Required | Description                                                  |
| ---------------- | -------- | ------------------------------------------------------------ |
| `DCM_BASE_URL`   | yes      | DCM host, e.g. `https://dcm.example.org` (without `/api/v1`) |
| `DCM_API_KEY`    | yes      | Your DCM API key, sent as the `api-key` header               |
| `DCM_TIMEOUT_MS` | no       | Per-request timeout in milliseconds (default `30000`)        |

If a required variable is missing or invalid, the server prints the problem to stderr and exits with code 1. Neither the API key nor the base URL is ever written to logs, error messages or tool results. Only API paths such as `/api/v1/case/42` appear.

## Using it from an MCP client

### Keep the URL and key out of the client config

Store the settings in a private env file outside the project, and let Node load it into the server process only. The MCP client config then holds just the file path, and the values never reach Claude's own shell environment or the conversation.

Create the file in a normal terminal, using an editor:

```sh
mkdir -p ~/.config/xbit-mcp && chmod 700 ~/.config/xbit-mcp
$EDITOR ~/.config/xbit-mcp/.env
chmod 600 ~/.config/xbit-mcp/.env
```

```sh
# ~/.config/xbit-mcp/.env
DCM_BASE_URL=https://dcm.example.org
DCM_API_KEY=your-key
```

When the key changes, edit this file and reconnect the server (in Claude Code: `/mcp`).

Avoid these alternatives:

- **`claude mcp add -e DCM_API_KEY=…` or an `env` block in the client config:** both store the key in plain text in the client's config file.
- **`${DCM_API_KEY}` placeholders filled from your shell:** Claude's Bash tool inherits that environment.
- **Typing a key into a `!` command in Claude Code:** the command and its output land in the conversation.

### Claude Code

```sh
claude mcp add xbit --scope user -- \
  node --env-file=/home/you/.config/xbit-mcp/.env \
  /absolute/path/to/xbit-mcp-server/dist/index.js
```

To stop Claude from reading the env file, add deny rules to `~/.claude/settings.json`:

```json
{
  "permissions": {
    "deny": ["Read(~/.config/xbit-mcp/**)", "Read(./.env)"]
  }
}
```

These rules reliably block Claude's file-reading tool, but blocking shell commands is only best-effort. For a hard guarantee, also enable Claude Code's sandbox (`/sandbox`) and deny reads of `~/.config/xbit-mcp` there.

### Claude Desktop

Add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "xbit": {
      "command": "node",
      "args": [
        "--env-file=/home/you/.config/xbit-mcp/.env",
        "/absolute/path/to/xbit-mcp-server/dist/index.js"
      ]
    }
  }
}
```

### Local runs with `.env`

For quick local runs you can also use a `.env` file at the project root. It is gitignored, so don't commit it. Node loads it with `--env-file`:

```sh
# .env
DCM_BASE_URL=https://dcm.example.org
DCM_API_KEY=your-key
```

```sh
npm run build
npx @modelcontextprotocol/inspector node --env-file=.env dist/index.js
```

## Tools

All list tools accept `start` (default 0), `length` (1-100) and optional `sortBy` / `sortDirection` (`asc` | `desc`). Record lists default to 25 items; `xbit_get_lookup` defaults to 100. DCM has no free-text search, so you find records by id, by case number, or by paging through lists.

| Tool                         | What it returns                                                    |
| ---------------------------- | ------------------------------------------------------------------ |
| `xbit_whoami`                | The DCM user the API key belongs to                                |
| `xbit_list_cases`            | Cases, paginated (`fullResponse` optional)                         |
| `xbit_get_case`              | One case by numeric `caseId` (`fullResponse` optional)             |
| `xbit_find_case_by_number`   | One case by its human-facing `caseNumber`                          |
| `xbit_list_evidence`         | Evidence items, paginated (`fullResponse` optional)                |
| `xbit_get_evidence`          | One evidence item by `id`                                          |
| `xbit_list_chain_of_custody` | Chain-of-custody records, paginated                                |
| `xbit_get_chain_of_custody`  | One chain-of-custody record by `id`                                |
| `xbit_list_memos`            | Memos, paginated, or every memo on a case with `caseId`            |
| `xbit_get_memo`              | One memo by `id`                                                   |
| `xbit_list_expenses`         | Expenses, paginated, or every expense on a case with `caseId`      |
| `xbit_get_expense`           | One expense by `id`                                                |
| `xbit_list_forensic_tools`   | Forensic tools, paginated                                          |
| `xbit_get_forensic_tool`     | One forensic tool by `id`                                          |
| `xbit_list_assets`           | Assets, paginated                                                  |
| `xbit_get_asset`             | One asset by `id`                                                  |
| `xbit_list_grants`           | Government grants, paginated                                       |
| `xbit_get_grant`             | One government grant by `id`                                       |
| `xbit_list_agencies`         | Agencies, paginated                                                |
| `xbit_get_agency`            | One agency by `id`                                                 |
| `xbit_list_users`            | Users, paginated; only users with that role if `roleId` is given   |
| `xbit_get_user`              | One user by `id`                                                   |
| `xbit_list_logs`             | API audit log, paginated, filterable by `method`, `url`, `userId`  |
| `xbit_get_lookup`            | A reference list by `kind` (types, reasons, roles, groups, ...)    |
| `xbit_get_form_schema`       | Field definitions for the case, evidence or chain-of-custody forms |

### Case id vs case number

These are different things:

- **Case id:** DCM's internal numeric key, always an integer. Every case-scoped input (`caseId` on `xbit_get_case`, `xbit_list_memos`, `xbit_list_expenses`) takes it.
- **Case number:** the human-facing reference, which can contain letters, numbers and symbols (e.g. `2026-CF-0142`). Only `xbit_find_case_by_number` takes it.

If you only have a case number, call `xbit_find_case_by_number` first and use the `id` it returns.

### Errors

Errors come back as tool results with `isError: true`, and the server keeps running:

| HTTP                    | Message                                                 |
| ----------------------- | ------------------------------------------------------- |
| 401                     | `DCM rejected the API key (401). Check DCM_API_KEY.`    |
| 403                     | `Your DCM user lacks permission for this record (403).` |
| 404                     | `No <entity> with <id or case number> found (404).`     |
| 406                     | `Evidence type <id> does not support a form (406).`     |
| 5xx / network / timeout | A short message with the status and request path        |

Responses over ~100 KB are truncated with a note to page with `start` / `length`.

## Development

```sh
npm run dev          # run from source with tsx (needs the env vars)
npm test             # vitest
npm test -- --coverage
npm run typecheck
npm run format
```

Project layout:

```
src/
  index.ts         entrypoint: config, client, stdio transport
  config.ts        env validation
  dcm-client.ts    read-only HTTP client (GET only)
  server.ts        createServer(): registers every tool module
  tools/           shared helpers and one module per domain
tests/             unit + in-memory MCP integration tests
tests/fixtures/    the 50 DCM GET operations (from SPEC.md Appendix A)
```

## Smoke test against the sandbox

The sandbox API key resets daily, so put that day's key in `.env` first. Then:

1. `npm run build && npx @modelcontextprotocol/inspector node --env-file=.env dist/index.js`
2. Call `xbit_whoami`. It should return your sandbox user.
3. Call `xbit_list_cases`, then `xbit_find_case_by_number` with a real case number, then `xbit_get_case` with the returned id.
4. Change `DCM_API_KEY` in `.env` to a wrong value, restart, and call `xbit_whoami`. You should get the 401 message, and the server should keep running.
