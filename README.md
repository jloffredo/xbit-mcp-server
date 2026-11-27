# xbit-mcp-server

A **read-only** [Model Context Protocol](https://modelcontextprotocol.io) server for the DCM (xBit) digital forensics case management API. It lets Claude and other MCP clients look up cases, evidence, chain of custody, memos, expenses, forensic tools, users and audit logs, and it **cannot change anything** in DCM.

- 25 curated `xbit_*` tools covering all 50 GET operations of DCM API v1.0.4
- Every tool is annotated `readOnlyHint: true`. The HTTP client has no method other than `get`, and a test asserts that only `GET` requests are ever issued
- **stdio mode:** one DCM instance and one API key per server process (`dist/index.js`)
- **HTTP mode (multi-user):** each DCM user gets a personal MCP URL, backed by their own key in an encrypted vault (`dist/http/main.js`, see [HTTP mode](#http-mode-multi-user))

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

## Vault (multi-user mode)

The vault stores each DCM user's API key, encrypted, behind a private capability URL. [HTTP mode](#http-mode-multi-user) uses it. The stdio server doesn't. This section covers running its database and maintenance commands. The design is in [`SPEC-key-vault.md`](SPEC-key-vault.md).

### Vault configuration

| Variable                        | Needed by                                     | Description                                                                                                                                                                              |
| ------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VAULT_DB_URL`                  | all                                           | `mysql://user:pass@host:3306/dbname`. Percent-encode special characters in the password. No query string.                                                                                |
| `VAULT_DB_TLS`                  | all                                           | `required` (default) or `off`. Keep `required` in production, even on a private network.                                                                                                 |
| `VAULT_DB_TLS_CA`               | all                                           | Path to a PEM CA bundle, if the MySQL certificate comes from a private CA. The certificate is always verified.                                                                           |
| `VAULT_DB_POOL_SIZE`            | server                                        | Connection pool size (default `10`)                                                                                                                                                      |
| `VAULT_DB_MAX_IDLE_SECONDS`     | server, `vault:purge-inactive`, `vault:rekey` | A pooled connection idle longer than this is closed instead of reused (default `240`, range 1–86400). Keep it below the database's or network's idle cutoff (TiDB Cloud Starter: 340 s). |
| `VAULT_DB_MAX_LIFETIME_SECONDS` | server, `vault:purge-inactive`, `vault:rekey` | A pooled connection older than this is closed instead of reused (default `1500`, range 60–86400)                                                                                         |
| `VAULT_INACTIVITY_DAYS`         | server, `vault:purge-inactive`                | Days without use before an entry expires and its URL stops working (default `180`)                                                                                                       |
| `VAULT_MASTER_KEYS`             | server, `vault:rekey`                         | `id:base64key[,id:base64key…]`. The first key encrypts; the others only decrypt. Ids are unique integers 1–65535.                                                                        |

`db:migrate` and `vault:purge-inactive` never read `VAULT_MASTER_KEYS`, so don't give it to them. None of the commands prints the DB password, a key or a token.

Generate a master key (32 random bytes, base64) and store it in your secret manager, not in the repository:

```sh
openssl rand -base64 32
# VAULT_MASTER_KEYS="1:<that value>"
```

Losing every master key makes every stored API key unreadable. Users would have to register again.

### Database setup

MySQL 8.4 (the version the tests run against). Create a database and two users:

- **Migrations** need `CREATE`, `ALTER`, `INDEX`, `SELECT` and `INSERT` on the vault database.
- **The server** at runtime needs only `SELECT`, `INSERT`, `UPDATE` and `DELETE`.

Then apply the schema, after `npm run build`:

```sh
npm run db:migrate   # prints "Applied vault migrations: 1, 2", or "Vault schema is up to date"
```

Run it again after each upgrade. It is safe to run from several hosts at once. The server refuses to start if the schema is behind or ahead of the build, and it never migrates on its own.

### Daily purge of inactive entries

Entries unused for `VAULT_INACTIVITY_DAYS` already stop working when someone tries them. This job deletes the rest, writing an `expired` audit event for each. Run it daily, e.g. from cron with the env vars in a root-only file:

```cron
15 3 * * * cd /opt/xbit-mcp-server && set -a && . /etc/xbit-vault/purge.env && npm run --silent vault:purge-inactive
```

It prints `purged N inactive entries` and exits 0. It can be re-run safely.

### Rotating the master key

1. Generate a new key and put it **first**, keeping the old one, on every server instance, then restart them:
   `VAULT_MASTER_KEYS="2:<new>,1:<old>"`
2. Re-encrypt every stored key with the new one:
   ```sh
   npm run vault:rekey
   # re-encrypted 120 entries with key 2; 0 changed concurrently; 0 could not be decrypted
   ```
   - If it reports entries that **changed concurrently**, an instance was still on the old ring. Re-run it once every instance has restarted.
   - If it reports entries that **could not be decrypted**, it exits 1. Do **not** remove the old key until you have found out why.
3. Once `vault:rekey` reports 0 re-encrypted, 0 changed and 0 undecryptable, remove the old key and restart the servers: `VAULT_MASTER_KEYS="2:<new>"`.

Users' capability URLs keep working throughout. Rekeying doesn't count as use, so it doesn't extend any entry's expiry.

## HTTP mode (multi-user)

One server for many DCM users. Each user's MCP URL is `https://<host>/mcp/<token>`. The server looks the token up in the [vault](#vault-multi-user-mode), calls DCM with **that user's** key, and serves the same 25 read-only tools as stdio. DCM alone decides what each user can see. The design is in [`SPEC-http-transport.md`](SPEC-http-transport.md).

> **Users register through the [portal API](#portal-api-registering-a-key).** The web UI on top of it (`portal-ui` in [`CAPABILITIES.md`](CAPABILITIES.md)) isn't built yet, so for now registration is a `curl` call.

**The URL is the credential.** Anyone who has it can read what that DCM user can read. It shows up in the client's MCP config, so treat that config as secret. A lost URL can be replaced, which revokes the old one, but it can never be shown again.

### HTTP configuration

HTTP mode needs the [vault variables](#vault-configuration) plus these. Put them all in one `chmod 600` env file outside the repository.

| Variable                         | Required            | Description                                                                                                                                                                                                 |
| -------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`                | yes                 | The public origin, e.g. `https://mcp.example.org`. `https:` only (`http:` is allowed for `localhost`/`127.0.0.1`). No path or query. Requests with any other `Host`, or another `Origin`, get 403.          |
| `DCM_BASE_URL`                   | yes                 | As in stdio mode                                                                                                                                                                                            |
| `DCM_TIMEOUT_MS`                 | no                  | As in stdio mode (default `30000`)                                                                                                                                                                          |
| `DCM_API_KEY`                    | **must not be set** | Each request uses its user's own key. The server refuses to start if a shared key is set.                                                                                                                   |
| `HTTP_HOST`                      | no                  | Bind address (default `127.0.0.1`). Keep it on loopback or a private address behind the proxy.                                                                                                              |
| `HTTP_PORT`                      | no                  | Port (default `3000`)                                                                                                                                                                                       |
| `HTTP_TRUST_PROXY`               | no                  | Which proxies' `X-Forwarded-For` to trust for the client IP: `loopback` (default), a hop count, or comma-separated IPs/CIDRs                                                                                |
| `HTTP_RATE_LIMIT_PER_TOKEN`      | no                  | Requests per minute per user (default `120`)                                                                                                                                                                |
| `HTTP_NOT_FOUND_LIMIT_PER_IP`    | no                  | Unknown-token requests per minute per client IP before that IP gets 429 for the rest of the minute (default `20`)                                                                                           |
| `PORTAL_UI_DIR`                  | no                  | Directory of the built portal UI (must contain `index.html`). Unset: no UI is served.                                                                                                                       |
| `PORTAL_NOTICE`                  | no                  | A fixed notice the portal shows above its header. The only value is `sandbox-demo` ("this server uses the DCM sandbox only"); needs `PORTAL_UI_DIR`. Unset: no notice, and `index.html` is served as built. |
| `PORTAL_RATE_LIMIT_PER_IP`       | no                  | `/api` requests per minute per client IP (default `10`)                                                                                                                                                     |
| `PORTAL_KEY_REJECT_LIMIT_PER_IP` | no                  | Keys DCM rejects per 15 minutes per client IP before that IP gets 429 on every `/api` request for the rest of the window (default `5`)                                                                      |

Rate limits are per process. Every problem is reported in one message, and no value is ever echoed.

### Running it

```sh
npm run build
npm run db:migrate                                    # with the vault DB variables
node --env-file=/etc/xbit-mcp/http.env dist/http/main.js   # or: npm run start:http, with the env set
```

- **Startup:** it prints one JSON line, `{"event":"listening","host":…,"port":…}`. With a pending migration it exits 1 and tells you to run `db:migrate`.
- **Shutdown:** on `SIGTERM` or `SIGINT` it stops accepting connections, waits up to 10 s for in-flight requests, closes the database pool and exits 0.

Connect a client to a user's URL:

```sh
claude mcp add --transport http xbit https://mcp.example.org/mcp/<token>
```

### Health and logs

- `GET /healthz`: `200 {"status":"ok"}` while the process is up (liveness).
- `GET /readyz`: `200 {"status":"ready"}` when MySQL answers within 2 s, otherwise `503 {"status":"unavailable"}` (readiness). Neither calls DCM.
- Both accept any `Host`, so orchestrator probes work.
- **Request log:** one JSON line per request on stdout, with `time`, `level`, `method`, `route` (a template like `/mcp/:token` or `/api/v1/registration`, never the real path), `status`, `durationMs` and `clientIp`. Requests whose token resolved also log `dcmUserId`, the JSON-RPC method and the tool name. Portal API requests log `apiOutcome` (`ok` or the error code) and, once the key is verified, `dcmUserId`.
- **Never logged:** tokens, keys, usernames, tool arguments, headers, bodies and query strings.

### Portal API: registering a key

Users register their own DCM API key and get their MCP URL from four endpoints. All are `POST`, take the body `{"apiKey": "<DCM API key>"}` with `Content-Type: application/json`, and check the key with DCM (`GET /api/v1/me`) before doing anything. The key is only ever read from the body. The full contract is in [`SPEC-portal-api.md`](SPEC-portal-api.md).

| Endpoint                            | Does                                                | Success                                                                                                                              |
| ----------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/v1/registration`         | Registers the key, or replaces the stored one       | `201 {"status":"created", …, "mcpUrl"}` the first time; `200 {"status":"updated", …}` after that, with no URL                        |
| `POST /api/v1/registration/status`  | Says whether this DCM user is registered            | `200 {"registered": true, "createdAt", "keyUpdatedAt", "tokenIssuedAt", "lastUsedAt", "expiresAt", …}` or `{"registered": false, …}` |
| `POST /api/v1/registration/reissue` | Issues a new URL; the old one stops working at once | `200 {"status":"reissued", …, "mcpUrl"}`                                                                                             |
| `POST /api/v1/registration/revoke`  | Deletes the registration; the URL stops working     | `200 {"status":"revoked", …}`                                                                                                        |

**`mcpUrl` is shown only on 201 and reissue, and never again.** Put it straight into your client's config ([Keep the URL and key out of the client config](#keep-the-url-and-key-out-of-the-client-config)). If you lose it, reissue.

**Each day, when the sandbox key changes:** `POST /api/v1/registration` with the new key. The response is `updated`, and **the URL stays the same**, so your client config doesn't change.

Keep the key out of your shell history and the process list. This function prompts for it and sends it on stdin (`printf` is a shell builtin, so the key is never a command-line argument):

```sh
xbit_portal() { # usage: xbit_portal registration | registration/status | registration/reissue | registration/revoke
  local key
  read -rsp 'DCM API key: ' key && echo >&2
  printf '{"apiKey":"%s"}' "$key" |
    curl -sS "https://mcp.example.org/api/v1/$1" \
      -H 'content-type: application/json' --data-binary @-
  echo
}

xbit_portal registration          # first time: 201 with mcpUrl
xbit_portal registration/status
```

Or keep the body in a `chmod 600` file outside the repository and point `curl` at it:

```sh
curl -sS https://mcp.example.org/api/v1/registration \
  -H 'content-type: application/json' --data-binary @"$HOME/.config/xbit-mcp/portal-key.json"
```

Against the local compose stack, use `https://localhost:8443` and add `--cacert ~/.config/xbit-mcp/caddy-root.crt` ([how to get it](#running-the-stack-with-docker-compose)).

**Errors** have the body `{"error":{"code":"…","message":"…"}}`, and the message never repeats what you sent:

| Status | `code`               | Meaning                                                                                    |
| ------ | -------------------- | ------------------------------------------------------------------------------------------ |
| 400    | `malformed_json`     | The body isn't valid JSON                                                                  |
| 400    | `invalid_request`    | The body isn't exactly `{"apiKey": "…"}`, or the key isn't 1–1024 visible ASCII characters |
| 401    | `key_rejected`       | DCM didn't accept the key                                                                  |
| 403    | `account_inactive`   | The DCM account is inactive                                                                |
| 404    | `not_registered`     | reissue or revoke with no registration                                                     |
| 404    | `not_found`          | Any other `/api` path                                                                      |
| 405    | `method_not_allowed` | Not `POST` (`Allow: POST`)                                                                 |
| 413    | `body_too_large`     | Body over 4 KiB                                                                            |
| 415    | `unsupported_media`  | `Content-Type` isn't `application/json`                                                    |
| 429    | `rate_limited`       | Too many requests or rejected keys from this IP (`Retry-After` in seconds)                 |
| 500    | `internal`           | Something unexpected                                                                       |
| 502    | `dcm_unavailable`    | DCM couldn't be reached or gave an unexpected answer                                       |
| 503    | `vault_unavailable`  | The database is unavailable (`Retry-After: 5`)                                             |

A request with a foreign `Host` or `Origin` gets the transport's 403 instead, with a JSON-RPC body.

**Rate limits are per client IP.** After `PORTAL_KEY_REJECT_LIMIT_PER_IP` rejected keys (default 5) in 15 minutes, that IP is blocked from all of `/api` for the rest of the window, valid keys included. **Users behind one NAT or office proxy share that limit**, so one person retrying an old key can block the others for up to 15 minutes. Set `HTTP_TRUST_PROXY` correctly, or every user looks like the proxy's IP. The compose stack uses the defaults.

### Behind a reverse proxy

Run a TLS-terminating proxy in front, on the same host. It must:

- terminate TLS and forward to `HTTP_HOST:HTTP_PORT`;
- **pass the original `Host` header** (with any port), which the server checks against `PUBLIC_BASE_URL`, and set `X-Forwarded-For`;
- not buffer or cache responses;
- **keep tokens out of its logs.** Proxies log the request URI by default, which here contains the user's credential.

Tested examples: [`docs/proxy/Caddyfile.example`](docs/proxy/Caddyfile.example) and [`docs/proxy/nginx.conf.example`](docs/proxy/nginx.conf.example).

- **Caddy:** filters both its access log and its own log, which records the URI on upstream errors.
- **nginx:** uses a redacted access-log format. Its error log prints the raw request line on upstream errors and can't be reformatted, so the example logs only `crit` for that server, and you lose nginx's upstream-error lines.

To check both examples end to end (Docker, TLS, upstream up and down), run:

```sh
bash docs/proxy/verify.sh
```

### Portal: the web page for users

The image serves a single page at `/` (from `PORTAL_UI_DIR`) where DCM users manage their own access, without touching the API by hand. A user pastes their DCM API key and presses one of four buttons:

- **Get my MCP URL / Update key:** the first time, shows their MCP URL once, with a **Copy** button. After that, replaces the stored key, and the URL keeps working.
- **Check status:** when they registered, when the URL was last used, and when it expires if unused.
- **Get a new URL** (asks first): the old URL stops working at once.
- **Delete registration** (asks first): the URL stops working and the stored key is deleted.

The page shows which DCM account the key belongs to. The key is cleared after every action, and it's never stored in the browser. The URL is shown only once, so users should save it straight away. The page is in English and Spanish: it follows the browser's language and has a toggle in the header. It also follows the system's light or dark theme, with a toggle for the current visit. Neither choice is stored.

It's a small React app in [`portal-ui/`](portal-ui/), with its own `package.json`. Its spec is [`SPEC-portal-ui.md`](SPEC-portal-ui.md).

```sh
npm run ui:install   # once
npm run ui:dev       # Vite on :5173, /api proxied to PORTAL_DEV_API (default http://localhost:3000)
npm run ui:test      # typecheck, tests with coverage, build, and the CSP check of the build
npm run ui:build     # portal-ui/dist; serve it with PORTAL_UI_DIR=portal-ui/dist
```

`PORTAL_DEV_API` must be the server's `PUBLIC_BASE_URL`: the proxy sends it as `Host` and `Origin`, so the server's Host/Origin check passes. To develop against the Compose stack, set `PORTAL_DEV_API=https://localhost:8443` and run `ui:dev` with `NODE_EXTRA_CA_CERTS` pointing at Caddy's root certificate (see below).

The page runs under a strict Content-Security-Policy: only same-origin scripts, styles and requests, no inline code. The build is checked against it, and the image build fails if it wouldn't fit.

## Running the stack with Docker Compose

[`deploy/compose.yaml`](deploy/compose.yaml) runs all of HTTP mode on one host:

| Service          | What it does                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `certs`          | Once: creates a private CA and a TLS certificate for MySQL (name `mysql`), so the app keeps `VAULT_DB_TLS=required` and verifies it |
| `mysql`          | MySQL 8.4, TLS required, not published. On first start it creates `vault_migrate` (schema only) and `vault_app` (rows only)         |
| `migrate`        | Runs `db:migrate` as `vault_migrate`, then exits. The app starts only if it succeeds                                                |
| `app`            | The HTTP server as `vault_app`, non-root, not published, with the portal at `/`. Healthy when `/readyz` is 200                      |
| `caddy`          | TLS and the token-redacting logs, published on `HTTPS_BIND:HTTPS_PORT` (default `127.0.0.1:8443`)                                   |
| `purge`, `rekey` | On demand only (profile `ops`)                                                                                                      |

```sh
cp deploy/env.example deploy/.env && chmod 600 deploy/.env   # fill it in: see the comments in the file
docker compose -f deploy/compose.yaml up -d --build --wait
curl --cacert <(docker compose -f deploy/compose.yaml exec caddy cat /data/caddy/pki/authorities/local/root.crt) https://localhost:8443/readyz
```

- **Local use (`PUBLIC_HOST=localhost`):** Caddy's internal CA issues the certificate. To let Node-based clients such as Claude Code trust it, copy the root out once:
  ```sh
  docker compose -f deploy/compose.yaml cp caddy:/data/caddy/pki/authorities/local/root.crt ~/.config/xbit-mcp/caddy-root.crt
  NODE_EXTRA_CA_CERTS=~/.config/xbit-mcp/caddy-root.crt claude
  ```
- **A real domain:** set `PUBLIC_HOST`, `HTTPS_PORT=443` and `HTTPS_BIND=0.0.0.0`, and point DNS at the host. Caddy gets a Let's Encrypt certificate. Publish port 80 as well if you need the HTTP challenge.
- **DB users and passwords** are created only when the `mysql-data` volume is first initialized. Changing a password in `deploy/.env` later has no effect. Use hex passwords (`openssl rand -hex 24`), because they go into `mysql://` URLs.
- **Daily purge**, from the host's cron:
  ```cron
  15 3 * * * cd /opt/xbit-mcp-server && docker compose -f deploy/compose.yaml run --rm purge
  ```
- **Master key rotation:** follow [Rotating the master key](#rotating-the-master-key), using `docker compose -f deploy/compose.yaml up -d app` to restart and `docker compose -f deploy/compose.yaml run --rm rekey` to re-encrypt.
- **Shutdown:** `docker compose -f deploy/compose.yaml stop` sends SIGTERM, and the app drains for up to 10 s (the grace period is 15 s).
- **Back up the `mysql-data` volume and the master key.** Neither is useful without the other.

## Demo deployment (Cloud Run)

A free, public demo, against the **DCM sandbox only**: Google Cloud Run for the app, TiDB Cloud Starter for the database. The design and its limits are in [`SPEC-exposure.md`](SPEC-exposure.md). It runs the same image as the Compose stack, with different settings.

Everything is driven from your machine by the scripts in `deploy/cloudrun/`:

| Script          | What it does                                                                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `guard.sh`      | One time, before anything else: enables the APIs, and creates the image repository (keeps 2 images), the log exclusion and the $1 alert budget. Prints the spend-cap steps. |
| `build-push.sh` | Builds the image for the current commit and pushes it                                                                                                                       |
| `migrate.sh`    | Applies the schema to TiDB, from your machine                                                                                                                               |
| `deploy.sh`     | Creates or updates the Cloud Run service                                                                                                                                    |
| `purge.sh`      | Deletes registrations unused for 72 hours (run it from cron)                                                                                                                |
| `teardown.sh`   | Deletes the service, its account, the secrets and the images                                                                                                                |

Every script prints each command before it runs it. Run any of them with `DRY_RUN=1` first to see exactly what it would do, or with `--help` for the list of what it touches. None of them takes or prints a secret.

### One-time setup

1. **Tools and accounts.**
   - Install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install), and run `gcloud auth login`.
   - Create a project and link a billing account. Google requires a card, even though the demo stays in the free tier (see [Costs](#costs-and-what-could-still-be-charged)).
   - Create a TiDB Cloud Starter instance in AWS `us-east-1`. **Don't add a payment method to TiDB.** Without one, it can only slow down at its free quota; it can never bill you.
2. **Settings.** Copy `deploy/cloudrun/env.example` to `deploy/cloudrun/.env` (gitignored), and fill in the project, the billing account and the sandbox URL. It holds names only.
3. **Guards first.** Run `deploy/cloudrun/guard.sh`. Then set the spend cap in the console, following the steps it prints: a monthly budget of $1 on Cloud Run only, with no credits subtracted and the spend cap turned on.
4. **Database and users.** In TiDB's SQL editor, create the database and two users. TiDB adds an instance prefix to every username (shown on the Connect page), so use it in the names. Generate each password with `openssl rand -hex 24`.
   ```sql
   CREATE DATABASE xbit_vault;
   CREATE USER '<prefix>.vault_migrate'@'%' IDENTIFIED BY '<password 1>';
   GRANT CREATE, ALTER, INDEX, SELECT, INSERT ON xbit_vault.* TO '<prefix>.vault_migrate'@'%';
   CREATE USER '<prefix>.vault_app'@'%' IDENTIFIED BY '<password 2>';
   GRANT SELECT, INSERT, UPDATE, DELETE ON xbit_vault.* TO '<prefix>.vault_app'@'%';
   ```
5. **Secrets for the service** (the master key and the app user's DB URL). Keep a private copy of the master key: without it, the stored keys can't be decrypted.
   ```sh
   umask 077; mkdir -p ~/.config/xbit-demo
   echo "1:$(openssl rand -base64 32)" > ~/.config/xbit-demo/master-keys
   gcloud secrets create xbit-demo-master-keys --replication-policy=automatic \
     --data-file="$HOME/.config/xbit-demo/master-keys"
   read -rsp 'App DB URL: ' u && printf '%s' "$u" | gcloud secrets create xbit-demo-db-url \
     --replication-policy=automatic --data-file=- ; unset u; echo
   ```
   The URL is `mysql://<prefix>.vault_app:<password 2>@<host>:4000/xbit_vault`, with special characters percent-encoded. `read -s` keeps it out of your shell history and off the screen.
6. **Local env files** for `migrate.sh` and `purge.sh`, each `chmod 600`. The scripts refuse to run with anything looser.
   ```sh
   # ~/.config/xbit-demo/migrate.env
   VAULT_DB_URL=mysql://<prefix>.vault_migrate:<password 1>@<host>:4000/xbit_vault
   VAULT_DB_TLS=required

   # ~/.config/xbit-demo/purge.env (the app user: purging needs DELETE)
   VAULT_DB_URL=mysql://<prefix>.vault_app:<password 2>@<host>:4000/xbit_vault
   VAULT_DB_TLS=required
   VAULT_INACTIVITY_DAYS=3
   ```
   TiDB's certificate comes from Let's Encrypt, which Node already trusts, so no `VAULT_DB_TLS_CA` is needed.

### Deploying and redeploying

Commit first: the image is tagged with the commit, and the scripts refuse uncommitted changes.

```sh
deploy/cloudrun/build-push.sh
deploy/cloudrun/migrate.sh      # "Vault schema is up to date" when nothing changed
deploy/cloudrun/deploy.sh
```

The demo's address goes in `deploy/cloudrun/.public-url`. Share that address, not the one the Cloud Run console shows first: the server answers only on its configured host, and gives 403 on the other one.

The service runs with at most one instance, scales to zero when idle, and shows the sandbox notice (`PORTAL_NOTICE=sandbox-demo`). Registrations unused for 72 hours stop working (`VAULT_INACTIVITY_DAYS=3`).

### Daily purge

Expired registrations stop working anyway. The purge deletes their rows. Run it once a day while your machine is on:

```cron
15 9 * * * cd /path/to/xbit-mcp-server && deploy/cloudrun/purge.sh >> "$HOME/.local/state/xbit-demo-purge.log" 2>&1
```

It uses the image that `deploy.sh` last deployed, whatever is checked out.

### Costs, and what could still be charged

- **The spend cap** pauses Cloud Run once its gross cost (before the free-tier discount) reaches $1 in a month. Normal demo use is a few cents gross, and $1 is well inside the free allowance. So the cap should stop the demo before its use could ever be charged, even allowing for the hours of lag before a cap takes effect.
- **The alert budget** emails you at the first cent that would really be charged ($0.01), then at 50% and 100% of $1.
- **Everything else** stays far inside the free tier, and none of it grows with traffic:
  - at most 2 images (0.5 GB free);
  - 2 secrets (6 versions free);
  - no request log, because it's excluded;
  - no jobs and no scheduler.
- **TiDB** has no payment method, so it can't charge.
- **What isn't guaranteed:** Google bills any usage that builds up before a cap takes effect. With these limits that should stay inside the free tier, but Google offers no hard cap for a whole project.

### Lifting the spend cap

When the cap is reached, the demo answers 5xx until the 1st of the next month. To bring it back sooner, open Cloud Run in the console. On the overview page, raise or lift the cap, then set it back to $1. It can take up to an hour to recover.

### Teardown

```sh
deploy/cloudrun/teardown.sh --yes
```

This deletes the service, its service account, both secrets and the image repository. It leaves the budget, the spend cap and the log exclusion (all free), the TiDB instance and its data, and your local env files. Delete the TiDB instance in its own console if you're done with it.

### For people using the demo

- It talks to the **DCM sandbox only**, and any registration may be deleted at any time.
- Sandbox keys change every day. When yours stops working, register the new key in the portal: your MCP URL stays the same.
- An MCP URL is a password. Don't share it, and revoke it in the portal if it leaks.

## Development

```sh
npm run dev          # stdio, from source with tsx (needs the env vars)
npm run dev:http     # HTTP mode, from source (needs the HTTP-mode env vars and MySQL)
npm test             # vitest (no Docker)
npm run test:integration   # MySQL 8.4 in Docker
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
  http/            HTTP mode: app, guards, rate limits, request log, health, entrypoint
  vault/           encrypted key vault (MySQL), migrations and maintenance commands
portal-ui/         the portal web page (React + Vite, its own package)
tests/             unit + in-memory MCP integration tests
tests/fixtures/    the 50 DCM GET operations (from SPEC.md Appendix A)
```

## Smoke test against the sandbox

The sandbox API key resets daily, so put that day's key in `.env` first. Then:

1. `npm run build && npx @modelcontextprotocol/inspector node --env-file=.env dist/index.js`
2. Call `xbit_whoami`. It should return your sandbox user.
3. Call `xbit_list_cases`, then `xbit_find_case_by_number` with a real case number, then `xbit_get_case` with the returned id.
4. Change `DCM_API_KEY` in `.env` to a wrong value, restart, and call `xbit_whoami`. You should get the 401 message, and the server should keep running.
