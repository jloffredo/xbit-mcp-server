# Spec: exposure

Module `exposure` of the multi-user initiative (see [`CAPABILITIES.md`](CAPABILITIES.md)), added to the map with this spec's approval. Status: **approved 2026-11-27; revision 1 approved 2026-11-27** (after E1: TiDB's dropped connections, Google's spend cap, the region). Plan: [`tasks/plan.md`](tasks/plan.md). It settles the map's open "Exposure" decision as far as it can today, and specifies a free, public demo deployment. It includes two small changes to other modules, the way portal-ui's U12 changed http-transport:

- an optional portal notice in http-transport (X15);
- the matching notice in portal-ui (X16).

It also depends on [`SPEC-key-vault.md`](SPEC-key-vault.md) Amendment 1 (A13–A15, stale pooled connections), which E1 found was needed for TiDB and Cloud Run.

## Assumptions

1. **Production exposure stays undecided.** _(User, 2026-11-27.)_ Every module keeps its "safe on the public internet" design. This spec doesn't deploy production, and it doesn't relax any module's rules.
2. **The demo is on the public internet.** Anyone can load the portal. Only people with a key for the DCM sandbox can register, so DCM is the gate. _(User, 2026-11-27: "me + people I give keys".)_
3. **Same image, same code.** The demo runs the existing `Dockerfile` build with MySQL. There's no SQLite and no demo-only code path. Only configuration differs from production. The portal notice (X15) is an optional setting that any deployment can use, and it's off by default.
4. **Google Cloud Run + TiDB Cloud Starter** (see "Platform choice"). Cloud Run needs a Google Cloud billing account with a card on file. The user accepts that as long as nothing is actually charged _(2026-11-27)_, so X11 adds Google's Cloud Run spend cap on top of the alerts.
5. **The platform's edge terminates TLS.** Google's front end sees request URLs, tokens included, in the clear. For a demo holding only sandbox keys, this is accepted. Production's exposure decision has to revisit it.
6. **Deployment and maintenance run from the user's machine** with `gcloud` and `docker`: building the image, `db:migrate` and `vault:purge-inactive`. Only the service runs in Google Cloud. There are no Cloud Run jobs (they may fall outside the free allowance), and no Cloud Scheduler, Cloud Build, CI/CD or git push.

## Objective

A demo URL that the user can hand to colleagues. They open the portal, see that it's a sandbox demo, register their sandbox key, get a personal MCP URL, and use it from Claude Code or the MCP Inspector. It costs nothing, and it holds to the same token-hygiene rules as the Compose stack.

### Acceptance

- **X1. Exposure decision recorded.** `CAPABILITIES.md` says: the demo is public, on Cloud Run; production is still undecided, and every module keeps its public-internet design. Deploying production needs an amendment to this spec that settles its exposure first.
- **X2. Same artifact.** The demo service runs an image built from the repo's `Dockerfile`, unchanged. No file under `src/` or `portal-ui/src/` checks whether it's running in the demo. X15–X16 add a general setting, not a demo switch.
- **X3. DCM.** `DCM_BASE_URL` is the sandbox. `DCM_API_KEY` is not set (H18 already enforces this).
- **X4. Database compatibility.** The existing MySQL integration tests (`tests/integration/`) pass against a TiDB Cloud Starter database, with `VAULT_DB_TLS=required` and the certificate verified. Two concurrent `db:migrate` runs apply the schema once, which proves `GET_LOCK` works. key-vault A13–A14 pass there too, and an opt-in slow test resolves an entry after 360 s idle. The demo uses two database users with the grants the README lists: one for migrations and one for the app.
- **X5. Service shape.** The service runs on Cloud Run with:
  - request-based billing;
  - 0 minimum and 1 maximum instances;
  - 1 vCPU and 512 MiB;
  - concurrency 20 and a 60 s request timeout;
  - `HTTP_HOST=0.0.0.0`;
  - `PUBLIC_BASE_URL` set to the service's `https://….run.app` origin.

  With one instance, the in-memory rate limits (H11, P9, P14) behave as designed. Scaling to zero resets them, which is accepted.

- **X6. Client IP.** `HTTP_TRUST_PROXY` is set so that `clientIp` in the app's request log is the caller's real public IP. An `X-Forwarded-For` header the caller adds itself doesn't change it. This is checked by hand from two networks.
- **X7. No tokens in platform logs.** Cloud Run's automatic request log (`run.googleapis.com/requests`) records full URLs, so an exclusion filter on the project's `_Default` log sink drops it before storage. After an MCP call, searching Logs Explorer for `"/mcp/"` finds no request-log entries. The app's own stdout logs show only `/mcp/:token` (H13). The user runs this check; the token is never pasted into the conversation.
- **X8. Secrets.** The service gets `VAULT_MASTER_KEYS` and the app user's `VAULT_DB_URL` from Secret Manager, as secret-backed env vars. Two local `chmod 600` env files outside the repo hold the URLs that `migrate.sh` and `purge.sh` use: the migration user's for migrate, and the app user's for purge, because purging needs `DELETE` and the migration user has none _(corrected in E6, 2026-11-27)_. The migration user's URL never leaves the user's machine. None is in the repo, the image, a deploy script's arguments or its output. The demo's master key is used for nothing else, and a copy is kept outside Google Cloud.
- **X9. Migrations.** `db:migrate` runs on the user's machine, as `docker run` of the same image with the local migrate env file, straight against TiDB over TLS. The service gets only the app user. The server's existing check refuses to start on a pending migration.
- **X10. Inactivity: 72 hours.** _(User, 2026-11-27.)_ The service and the purge get `VAULT_INACTIVITY_DAYS=3`. An entry unused for 72 hours stops working on its next use, whatever else happens. `vault:purge-inactive` runs on the user's machine, the same way as X9 but as the app user (X8), either by hand or from a local cron entry that the README shows. It deletes such entries whenever it runs. No code change: the setting already accepts 1–3650.
- **X11. Never charged.** Google Cloud has no hard cap for a whole project, so this is layered:
  - **Spend cap on Cloud Run:** a spend cap budget of **$1 per month** on the project's Cloud Run service.
    - It counts gross estimated cost, before the free-tier credit, and pauses Cloud Run when the cap is reached. Nothing is deleted. The cap lifts at the start of the next month, or by hand.
    - Normal demo use is a few cents gross a month, and $1 gross is about a quarter of what the free compute allowance is worth. So the cap pauses the demo long before its use could leave the free allowance, even allowing for enforcement lag.
  - **Alerts:** a second budget covers the whole project, with all credits subtracted, so it shows the net cost that would actually be charged. Its amount is $1, and it emails at 1% ($0.01), 50% and 100%. It covers the services the spend cap doesn't.
  - **Limits:**
    - The single instance (X5) caps compute.
    - TiDB never gets a payment method, so it can only throttle at its free quota.
    - Every other service is bounded by configuration, not traffic (X17).
  - **Live check:** if Google allows a cap that low, a temporary $0.01 cap is set and a small load run, all inside the free allowance, to see the service pause. The cap is then restored to $1 and lifted. If a cap that low isn't allowed, the result records that the cap was configured but couldn't be tested live.
  - **What's left:** Google bills anything that builds up before a cap takes effect. Because the cap is gross and sits well below the free allowance, that lag should fall inside the free tier. The README states this plainly. _(The custom kill switch in the first version of this spec is dropped. It needed a service account with Billing Account Administrator rights, and the native cap does the job without one.)_
- **X12. Cold start.** After at least 30 minutes idle, `tools/list` on a registered URL succeeds within 15 s, and the portal page loads within 15 s. The measured times are recorded in the task list.
- **X13. Smoke.** This repeats the http-transport smoke against the demo URL:
  - register in the portal with the sandbox key of the day;
  - MCP Inspector lists 25 tools;
  - `xbit_whoami` and `xbit_list_cases` return sandbox data;
  - after revoking, the URL gets 404.

  One more check: on a later day, registering the new sandbox key keeps the same URL. This confirms that the sandbox keeps DCM user ids across its daily reset. If it doesn't, X16's second sentence is dropped. The URL is read from a scratchpad file, never printed.

- **X14. Docs.** The README gets a section, "Demo deployment (Cloud Run)", with these parts:
  - the one-time setup: project, the spend cap and the alert budget, TiDB instance and users, secrets, log exclusion;
  - the deploy and redeploy steps;
  - migrate and purge from your machine, with the cron example;
  - lifting the spend cap after it fires;
  - teardown;
  - a short note for demo users.
- **X15. Portal notice setting (http-transport).** A new optional variable, `PORTAL_NOTICE`, takes a fixed set of values: today only `sandbox-demo`.
  - **Bad value:** an unknown value is a `ConfigError` that names the variable and doesn't echo the value (H17).
  - **When set:** every response that delivers `index.html` (`/`, `/index.html` and the SPA fallback) carries exactly one `<meta name="xbit-portal-notice" content="sandbox-demo">`, inserted before `</head>`. The server checks for `</head>` at startup.
  - **When unset:** `index.html` is served byte-for-byte as built.
  - **Nothing else changes:** the CSP, the headers and every other file are untouched. The content is always one of the fixed values, never free text.
- **X16. Portal notice (portal-ui).** When the page finds that meta tag with a value it knows, it shows the notice as `<p role="note">` above the header. The notice uses the existing warning colors, whose contrast is already tested (U19), in the current language:
  - **en:** "Demo server: it uses the DCM sandbox only, and any registration may be deleted at any time. Sandbox keys change every day: register the new key and your MCP URL stays the same."
  - **es:** "Servidor de demostración: usa solo el sandbox de DCM y cualquier registro puede borrarse en cualquier momento. Las claves del sandbox cambian cada día: registra la nueva clave y tu URL de MCP sigue siendo la misma."

  With no meta tag, or a value it doesn't know, the page renders exactly as today.

- **X17. Inside the free allowances.** Each of these has its own setting or check:
  - **Artifact Registry:** a cleanup policy keeps only the newest 2 images, within the 0.5 GB free.
  - **Secret Manager:** 2 secrets, at most 6 active versions; old versions are destroyed on rotation. Each instance start reads both, against 10k free reads.
  - **No Cloud Run jobs, Cloud Scheduler or Pub/Sub** are used.
  - **Logging:** stays far under the 50 GiB free once the request log is excluded.
  - **Egress:** responses stay small.

  E1 rechecked the figures through search summaries of Google's pages (see `tasks/todo.md`). E7 confirms them in the console.

## Platform choice

| Option                      | Verdict    | Why                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Cloud Run** (app)         | **Chosen** | Runs the Dockerfile as is. The monthly free allowance (2M requests, 180k vCPU-s on request-based billing) is far above demo traffic. Cold starts take seconds. A native spend cap (GA 2026-10) pauses it before it can cost money. Needs a card on file.                                                           |
| **TiDB Cloud Starter** (DB) | **Chosen** | MySQL-compatible. 5 GiB and 50M request units per month free per instance, and it throttles at the quota instead of billing. No card needed. TLS uses a public CA (Let's Encrypt). AWS regions only, so `us-east-1`. It drops idle connections after 340 s (key-vault A13–A14). Compatibility gets verified in X4. |
| Render free                 | Fallback   | No card needed, but it sleeps after 15 min and takes about a minute to wake, which can exceed MCP client timeouts. Its free Postgres is irrelevant to us.                                                                                                                                                          |
| Koyeb free                  | Rejected   | Reports say a card and a $29 pre-authorization are required since February 2026. Only one 0.1 vCPU instance.                                                                                                                                                                                                       |
| Aiven free MySQL            | Rejected   | Reported closed to new services in November 2026 and retired on 2026-12-21.                                                                                                                                                                                                                                        |
| Vercel                      | Rejected   | Serverless functions, not a long-running server. The filesystem is ephemeral, so SQLite there loses data.                                                                                                                                                                                                          |
| SQLite on a free host       | Rejected   | Free plans have no persistent disk. It would also mean a second store, a second migration set and different locking.                                                                                                                                                                                               |

Free-tier figures were rechecked in E1 on 2026-11-27: TiDB on its own docs pages, Google through search summaries of its official pages.

## Design

```
caller ──TLS──▶ Google front end ──▶ Cloud Run service "xbit-mcp-demo" (1 instance max)
                (request log dropped      │  /  /api  /mcp/:token  /healthz  /readyz
                 by sink exclusion)       ├──TLS (verified)──▶ TiDB Cloud Starter
                                          └──HTTPS──▶ DCM sandbox
Secret Manager ──▶ VAULT_MASTER_KEYS, VAULT_DB_URL (app user)
Spend cap $1 gross/month ──▶ pauses Cloud Run      Budget $1 net ──▶ email at $0.01, 50%, 100%
User's machine: docker build/push · docker run … db:migrate / vault:purge-inactive ──TLS──▶ TiDB
```

- **No Caddy.** Cloud Run provides TLS and the public hostname. The "Behind a reverse proxy" requirements map onto it like this: TLS is Google's; `Host` is preserved; `X-Forwarded-For` is set (X6); log redaction is X7.
- **Port.** Cloud Run sends traffic to `$PORT` (8080). The service sets `HTTP_PORT=8080` explicitly, with no code change.
- **Image.** Built locally with `docker build` from the repo's `Dockerfile`, then pushed to Artifact Registry in the same region. The same local image runs `db:migrate` and `vault:purge-inactive`.
- **Portal notice.** `staticUi` reads `index.html` once at startup when `PORTAL_NOTICE` is set, and serves the version with the meta tag from memory, for `/index.html` and the SPA fallback alike. The UI reads the tag synchronously before its first render, so the page doesn't shift when the notice appears.
- **Region.** Cloud Run and Artifact Registry in **`us-east4`** (Northern Virginia), next to TiDB in AWS **`us-east-1`**. The free allowance is per billing account and isn't tied to a region. E7 confirms that `us-east4` is in Cloud Run's lower price tier.
- **Files.** `deploy/cloudrun/` holds the scripts. They read project and region names from `deploy/cloudrun/.env` (gitignored), never take secret values as arguments, and are safe to re-run.

## Configuration

| Variable                                                     | Demo value                                                            | Source                                           |
| ------------------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------------------------ |
| `PUBLIC_BASE_URL`                                            | `https://xbit-mcp-demo-<hash>.<region>.run.app`                       | env                                              |
| `HTTP_HOST`, `HTTP_PORT`                                     | `0.0.0.0`, `8080`                                                     | env                                              |
| `HTTP_TRUST_PROXY`                                           | settled by X6 (a hop count, expected to be `1`)                       | env                                              |
| `PORTAL_NOTICE`                                              | `sandbox-demo` (new, X15; unset by default)                           | env                                              |
| `DCM_BASE_URL`                                               | the sandbox URL                                                       | env                                              |
| `VAULT_DB_URL`                                               | app user (service, local purge); migrate user (local migrate)         | Secret Manager (service); local `chmod 600` file |
| `VAULT_DB_TLS`                                               | `required`, with no `VAULT_DB_TLS_CA` (public CA)                     | env                                              |
| `VAULT_MASTER_KEYS`                                          | `1:<openssl rand -base64 32>`, demo only                              | Secret Manager                                   |
| `VAULT_INACTIVITY_DAYS`                                      | `3` (72 hours, X10)                                                   | env                                              |
| `VAULT_DB_POOL_SIZE`                                         | `5`                                                                   | env                                              |
| `VAULT_DB_MAX_IDLE_SECONDS`, `VAULT_DB_MAX_LIFETIME_SECONDS` | `240`, `1500` (key-vault A15 defaults; below TiDB's 340 s and 30 min) | env                                              |

## Commands

```sh
deploy/cloudrun/build-push.sh     # docker build + push the image to Artifact Registry
deploy/cloudrun/guard.sh          # spend cap, alert budget, log exclusion, registry cleanup policy
deploy/cloudrun/migrate.sh        # docker run <image> db:migrate with the local migrate env file
deploy/cloudrun/purge.sh          # docker run <image> vault:purge-inactive, same env file (cron-friendly)
deploy/cloudrun/deploy.sh         # create/update the service with the spec's settings and secrets
deploy/cloudrun/teardown.sh       # delete the service, images and secrets (not the TiDB instance)
VAULT_TEST_EXTERNAL_DB_URL=... npm run test:integration   # X4: run the integration suite against TiDB
npm test && npm run ui:test       # X15, X16 tests included
```

The script names are a proposal; the plan settles them.

## Project Structure

```
deploy/cloudrun/              → scripts and env.example for the demo (new)
src/http/static-ui.ts         → X15 meta injection; src/http/config.ts → PORTAL_NOTICE
portal-ui/src/                → X16: notice component, en/es messages, styles
tests/integration/            → global-setup gains an external-DB mode for X4 (no Docker)
README.md                     → "Demo deployment (Cloud Run)" section, PORTAL_NOTICE row
CAPABILITIES.md               → exposure row and decision line
SPEC-http-transport.md, SPEC-portal-ui.md → a one-line pointer to X15 / X16
```

## Testing Strategy

- **Automated, existing:** the full suites stay green: `npm test`, `npm run test:integration` against Docker MySQL, and `npm run ui:test` (311 tests, 100% lines).
- **X4:** one run of the integration suite against TiDB. Its external-DB mode skips the tests that pause the container or need root on the DB, and the plan lists which ones.
- **X15 (`tests/http/`):**
  - With `PORTAL_NOTICE=sandbox-demo`, `/`, `/index.html` and a deep link each contain the meta tag exactly once, with the CSP unchanged.
  - Unset, the body equals the file's bytes.
  - An unknown value is a `ConfigError` that doesn't echo the value.
  - An `index.html` without `</head>` fails startup.
- **X16 (`portal-ui/tests/`):**
  - The notice shows in en and es, with `role="note"`, and switches with the language toggle.
  - With no meta tag, or an unknown value, nothing renders.
  - The contrast test still covers the warning pair, and `check:build` still passes.
- **Scripts:** `shellcheck` on `deploy/cloudrun/*.sh`, with `set -euo pipefail`. You review each script before its first real run.
- **Manual:** X6, X7, X11 (the spend cap's live check), X12 and X13 are checked by hand and recorded in the task list. Secrets and URLs stay in files, never in the conversation.

## Boundaries

- **Always:**
  - Keep the demo on the same image and code as production would use.
  - Keep the service's secrets in Secret Manager, and the local migrate and purge URLs in `chmod 600` files.
  - Read the demo URL from a file.
  - Check the log exclusion (X7) and the spend cap (X11) before giving anyone the demo URL.
- **Ask first:**
  - Anything that could cost money or raises a quota or limit: the spend cap, the budget, `--max-instances`, instance size.
  - Any Cloud Run job, Scheduler job or other new Google Cloud service.
  - Creating or deleting Google Cloud or TiDB resources the first time; scripts are reviewed before they run.
  - Any change under `src/` or `portal-ui/` beyond X15–X16.
  - New dependencies.
  - A custom domain.
  - A new `PORTAL_NOTICE` value.
- **Never:**
  - Point the demo at a non-sandbox DCM.
  - Reuse a demo master key or DB password anywhere else.
  - Print or commit secrets, tokens or MCP URLs.
  - Turn off DB TLS or certificate verification.
  - Add a payment method to TiDB.
  - Push to a git remote.
  - Add demo-only branches to application code.
  - Let `PORTAL_NOTICE` carry free text into the page.

## Success Criteria

1. X1–X17 each have a recorded result: an automated test for X4, X15 and X16, and the rest checked by hand on the live demo.
2. All existing suites pass on `main`, and the only changed assertions are the ones X15 and X16 need.
3. In the first full month, the Cloud Billing report and the TiDB usage page both show $0.00.
4. Someone the user gives a sandbox key to can connect Claude Code to their own URL using only the portal notice and the README's demo-user note.

## Resolved Questions

1. **Demo inactivity:** 72 hours, so `VAULT_INACTIVITY_DAYS=3` (X10). _(User, 2026-11-27.)_
2. **Demo notice:** yes, shown in the portal (X15, X16). It's delivered as a fixed server setting, so the image stays the same. _(User, 2026-11-27.)_
3. **Google Cloud billing account:** accepted, provided nothing is actually charged. Hence the spend cap, alerts and limits in X11, and the honest statement of what's left. _(User, 2026-11-27.)_
4. **Revision 1, after E1:** _(User, 2026-11-27: "go ahead with all three".)_
   - TiDB's dropped connections are fixed by key-vault Amendment 1.
   - The native Cloud Run spend cap replaces the custom kill switch.
   - Migrate and purge run from the user's machine, so there are no Cloud Run jobs, Scheduler or Pub/Sub.
   - The region is `us-east4`.

## Open Questions

None.
