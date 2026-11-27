# Tasks: exposure (free public demo)

Spec: [`SPEC-exposure.md`](../SPEC-exposure.md) (revision 1) and [`SPEC-key-vault.md`](../SPEC-key-vault.md) Amendment 1 · Plan: [`plan.md`](plan.md) · Map: [`CAPABILITIES.md`](../CAPABILITIES.md)

**Standard verify for code tasks:**

- `npm run typecheck && npm test` (687 tests today);
- `npm run ui:test` (311 tests, 100% lines) when `portal-ui/` changes;
- `npm run test:integration` when `src/http/` wiring or `src/vault/mysql-*` changes.

Any edit to an existing test is listed in the task result, with the reason. Tests are named with the spec's ids (`X15: …`).

**For live tasks:**

- Secrets, tokens and MCP URLs stay in files and are never printed.
- Each new Google Cloud or TiDB resource is confirmed with you before it's created.

---

## Phase 1: Facts and code (no cloud account needed)

- [x] **Task E1: Recheck vendor facts; TiDB compatibility notes** (S)
  - **Result (2026-11-27):**
    - **How the facts were gathered:** TiDB pages were read directly. Google's docs site (`docs.cloud.google.com`) is blocked for page fetches in this session, so the Google figures come from search summaries of the official pages. E7 rechecks them in the console.
    - **Cloud Run:**
      - The free allowance for request-based billing is 2M requests, 180k vCPU-s and 360k GiB-s per month. It's per billing account, priced at us-central1 rates, and not limited by region.
      - **Jobs:** no free-tier line found for standard jobs (they cost $0.000018 per vCPU-s). Delayed Jobs have their own allowance.
    - **Other free limits:**

      | Service           | Free allowance                                                       |
      | ----------------- | -------------------------------------------------------------------- |
      | Artifact Registry | 0.5 GB per billing account                                           |
      | Secret Manager    | 6 active versions and 10k access operations                          |
      | Cloud Scheduler   | 3 jobs per billing account (paused jobs count)                       |
      | Pub/Sub           | 10 GiB                                                               |
      | Logging           | 50 GiB per project; excluded logs aren't ingested and aren't charged |

    - **Budgets:**
      - **Message fields:** `costAmount`, `budgetAmount`, `currencyCode`, `alertThresholdExceeded` (only once a threshold is crossed), `costIntervalStart`, `budgetDisplayName`. Delivery is at-least-once, on a regular schedule.
      - **Credits:** free-tier usage is applied as a credit in the "Discounts" group. A budget that subtracts all credits shows net cost, so $0 while inside the free tier.
    - **New since the spec: spend cap budgets are GA for Cloud Run** (2026-10-12/13).
      - **Scope:** one project and one service (Cloud Run or Cloud Run functions), on a monthly period.
      - **Trigger:** gross estimated cost, with credits not subtracted.
      - **When the cap is hit:** Cloud Run is paused (5xx, no new job tasks) until the next month or until the cap is lifted by hand. Nothing is deleted.
      - **Lag:** enforcement isn't instant, and any overage is billed.
    - **Disabling billing with a function**, the pattern in the spec, needs the Billing Account Administrator role on the billing account for the function's service account.
    - **`X-Forwarded-For` on Cloud Run:** values the client sends are kept on the left, and Google appends its own entries. No official doc gives the exact layout, so E8's live check (X6) stays necessary.
    - **TiDB Cloud Starter:**
      - 5 GiB of row storage and 50M RU per month per instance, with up to 5 free instances. No card is needed. At the quota, new connections are refused and existing ones throttled.
      - **Regions:** AWS us-west-2, us-east-1, ap-southeast-1, ap-northeast-1, eu-central-1 and sa-east-1. There's **no Google Cloud region**.
      - **Users:** usernames carry an instance prefix (`<prefix>.name`). `CREATE USER` and `GRANT` are documented.
      - **TLS:** only TLS 1.2 and 1.3, with a Let's Encrypt certificate (ISRG Root X1, in the system bundle).
      - **SQL:**
        - `GET_LOCK` is supported: names up to 64 characters, timeouts clamped to 1–3600 s, locks apply cluster-wide.
        - Transactions are pessimistic by default (since v3.0.8), with no gap locks, and each transaction is capped at 30 min.
        - `utf8mb4` is supported.
        - `AUTO_INCREMENT` values aren't always sequential.
        - `ENUM`, `DATETIME(3)`, `BINARY`, multi-statement queries and the `ENGINE=` clause aren't mentioned, so E2 tests them for real.
      - **Connections:** client connections can be cut after **30 min**, and the AWS public endpoint drops idle connections after **340 s**. TCP keep-alive doesn't prevent that. The limit is 400 concurrent connections.
    - **mysql2 3.24.6 (read in `node_modules`):** idle cleanup runs only when `maxIdle < connectionLimit`, and our pool sets neither. So idle connections are kept forever, and after 340 s idle against TiDB the next query gets a dead connection. On Cloud Run, CPU is throttled between requests, so a timer-based cleanup can't be relied on either.
    - **Outcome:** three material differences from the spec were taken to the user, who approved all three on 2026-11-27. They became SPEC-exposure revision 1 and key-vault Amendment 1, and this plan and task list were revised to match.
  - Description: read the vendors' own pages for:
    - Cloud Run's free allowance (request-based billing, regions);
    - Artifact Registry, Secret Manager, Cloud Scheduler, Pub/Sub, Logging and egress free limits;
    - how a budget's `costAmount` treats credits and free-tier usage, and whether budget messages can be published by hand for testing;
    - the Cloud Billing API call and role needed to detach billing;
    - TiDB Cloud Starter's quota, regions, username prefix, TLS CA, `GET_LOCK`, `ENUM`, pessimistic `FOR UPDATE`, `CREATE USER`/`GRANT`, and its idle-connection timeout.
  - Acceptance:
    - Each figure the spec relies on is confirmed or corrected, with its source URL, in this task's result.
    - Any material difference is brought back to you before E5 and E6.
    - The kill-switch threshold rule is written down.
  - Verify: the result lists a source for every figure in the spec's "Platform choice" table and in X17.
  - Files: `tasks/todo.md`, and `SPEC-exposure.md` only if a figure needs correcting.

- [x] **Task K1: key-vault Amendment 1, stale pooled connections (A13–A15)** (M)
  - **Result (2026-11-27):**
    - **`MysqlVaultStore`:**
      - Every operation now takes its connection through `#acquire`. That checks idle time (since the last release) and age (since first seen), using a `WeakMap` keyed on mysql2's inner connection. A stale connection is destroyed, which also takes it out of the pool.
      - Reads, `ping` and `touch` go through `#withConnection` with one retry. `reencrypt` has no retry.
      - `#transaction` notes when `COMMIT` has been sent, retries a lost connection once only before that point, and keeps the deadlock and duplicate-key retries as they were.
      - Any error mysql2 marks `fatal` destroys the connection, but only the four A14 codes are retried.
    - **Config:**
      - `VAULT_DB_MAX_IDLE_SECONDS` and `VAULT_DB_MAX_LIFETIME_SECONDS` are read for the server and for purge/rekey through `loadVaultConfig` and `loadVaultPurgeConfig`. `loadVaultDbConfig` (migrate) ignores them.
      - The defaults live in the exported `DB_POOL_DEFAULTS` (240 s, 1500 s). The store uses them too when a config has no limits, as with the test helpers' literals.
    - **Tests:**
      - `tests/vault/mysql-store.unit.test.ts` (22 tests, fake pool, injected clock): A13 by idle time, by age, and from release time; A14 for each of the 4 codes and each repeatable read; a second failure; a non-connection error; a fatal error with another code; `reencrypt`; a transaction lost at `BEGIN`, before `COMMIT` and during `COMMIT`; a repeat that fails too; deadlock retries unchanged.
      - `config.test.ts`: 10 new cases.
      - Integration: 3 new tests on an isolated fresh database:
        - a `KILL CONNECTION`, then `resolve` and `upsertKey` succeed on a new connection id;
        - after the idle limit (1 s), a new connection is used;
        - within the limit, the connection is reused.
    - **Mutation checks**, each restored after:

      | Mutation                       | Failing tests                          |
      | ------------------------------ | -------------------------------------- |
      | No staleness check             | 2 unit, plus the integration idle test |
      | Retry after `COMMIT`           | 1                                      |
      | `reencrypt` retried            | 1                                      |
      | A second retry allowed         | 1                                      |
      | `release` instead of `destroy` | 17                                     |

    - **One honest limit:** the `KILL` integration test also passes without A13. mysql2 removes a connection that the server closes cleanly (it gets the `end` event before the next query). So that test proves recovery, and the unit tests prove the retry logic. The real silent drop (TiDB's 340 s) is E2's slow test, run with a high idle limit so that only A14 can save it.
    - **Existing test edited:** `config.test.ts` "parses a minimal env with defaults" now expects the two new default fields in `config.db`.
    - **Verify:** `typecheck` ok; `npm test -- --coverage` 719 passed (was 687); `npm run test:integration -- --coverage` 121 passed, `mysql-store.ts` at 92.8% of lines; `build` ok; Prettier ok.
  - Description:
    - In `MysqlVaultStore`, route every query through one helper that:
      - takes a connection with `getConnection`;
      - destroys connections that are stale by idle time or by age (A13);
      - destroys a connection on a connection-level error, and retries once where A14 allows.
    - `#transaction` notes when `COMMIT` has been sent.
    - Add `VAULT_DB_MAX_IDLE_SECONDS` and `VAULT_DB_MAX_LIFETIME_SECONDS` to `src/vault/config.ts`, read by the server, purge and rekey (A15).
    - Add an optional `now` to `createMysqlVaultStore`'s options for tests.
    - Add two README rows.
  - Acceptance (tests named `A13: …`, `A14: …`, `A15: …`):
    - **Unit, with a fake pool:**
      - stale connections are destroyed by idle time and by age;
      - a failure before `COMMIT` is retried once;
      - a failure during `COMMIT` and a failing `reencrypt` aren't retried;
      - a second failure is thrown;
      - a non-connection error isn't retried.
    - **Config:** defaults, range edges, and an invalid value that isn't echoed.
    - **Integration:**
      - `KILL` on the pooled connection, then `resolve` and `upsertKey` succeed on a new `CONNECTION_ID()`;
      - with `VAULT_DB_MAX_IDLE_SECONDS=1`, an operation after 1.1 s idle uses a new connection;
      - the contract suite is unchanged.
    - Coverage stays at 90% of lines or more in both runs.
  - Verify: `npm run typecheck && npm test -- --coverage && npm run test:integration -- --coverage`.
  - Files: `src/vault/mysql-store.ts`, `src/vault/config.ts`, `tests/vault/mysql-store.unit.test.ts` (new), `tests/vault/config.test.ts`, `tests/integration/vault.mysql.test.ts`, `README.md`.

- [ ] **Task E2: Integration suite against TiDB (X4)** (M)
  - Description:
    - Add the external-DB mode to `tests/integration/global-setup.ts`, plus whatever `db.ts` needs. It's controlled by `VAULT_TEST_EXTERNAL_DB_URL` and `VAULT_TEST_EXTERNAL_ROOT_URL`.
    - Skip the Docker-only tests in that mode, each one named.
    - Add the concurrent double `db:migrate` check, if it's not already covered.
    - Add the 360 s idle tests, which run only with `VAULT_TEST_SLOW=1`: one with the default idle limit (A13 handles it), and one with `VAULT_DB_MAX_IDLE_SECONDS=3600` (only A14 can handle it).
    - You create a TiDB Starter instance in AWS `us-east-1`, with no payment method, and put the two URLs in a scratchpad env file. I run the suite with them loaded from the file.
  - Acceptance:
    - The suite passes against TiDB, with TLS verified, including A13–A14.
    - Two concurrent migrate runs apply the schema once.
    - The slow idle test passes.
    - The Docker-mode suite is unchanged and still green.
  - Verify: `npm run test:integration` (Docker), then the same with the env file loaded, then with `VAULT_TEST_SLOW=1`.
  - Files: `tests/integration/global-setup.ts`, `tests/integration/db.ts`, one or two test files, and the README's development section.

- [x] **Task E3: `PORTAL_NOTICE` on the server (X15)** (S)
  - **Result (2026-11-27):**
    - **Config:**
      - `PORTAL_NOTICE` is a zod enum over the exported `PORTAL_NOTICES` (`["sandbox-demo"]`), with the fixed message "must be one of: sandbox-demo".
      - An empty value is rejected, as `HTTP_HOST=""` already is. That's the existing convention.
      - Two new checks with fixed messages: the notice "requires PORTAL_UI_DIR", and "needs an index.html with a </head> tag". The second runs at config load, so startup fails before the vault is opened.
    - **`staticUi(dir, notice?)`:**
      - It reads `index.html` once, inserts the meta tag before the first `</head>`, and serves that buffer for `/index.html` and for the SPA fallback (which covers `/` and deep links).
      - Its headers match `sendFile`'s except for one: there's no `Accept-Ranges`, because the in-memory body doesn't support range requests. The test found this difference and now asserts it.
      - Without a notice, the code path is the old one.
    - **Compose:**
      - `PORTAL_NOTICE:` has no value in `deploy/compose.yaml`, so it's passed only when set.
      - Checked with a container: unset in the shell and `.env` means unset inside, and a value in `.env` passes through.
      - There's a commented line in `deploy/env.example`.
    - **Docs:** a README config row, and a sentence added to H16 in `SPEC-http-transport.md`.
    - **Tests:**
      - `tests/http/portal-notice.test.ts`, 7 tests:
        - exactly one tag on `/`, `/index.html` and a deep link;
        - the CSP and every other header unchanged;
        - HEAD;
        - assets untouched;
        - byte-for-byte without a notice;
        - `</head>` missing;
        - first `</head>` only.
      - `tests/http/config.test.ts`: 9 new cases.
    - **Mutation checks:**

      | Mutation                        | Failing tests |
      | ------------------------------- | ------------- |
      | `/index.html` not intercepted   | 3             |
      | No config `</head>` check       | 1             |
      | Tag inserted at every `</head>` | 1             |

      A fourth one survived: HEAD sending the body. Node already drops a HEAD body, so the explicit HEAD branch was redundant and has been removed.

    - **Existing tests edited:** none.
    - **Verify:** `typecheck` ok; `npm test -- --coverage` 735 passed (was 719); `npm run test:integration` 121 passed; `build` ok; Prettier ok.
  - Description:
    - Add `PORTAL_NOTICE` to the zod config schema, accepting only `sandbox-demo`.
    - Wire it through `HttpConfig.portalNotice` to `staticUi(dir, notice)`, which reads `index.html` once and inserts the meta tag before `</head>`, failing startup if `</head>` is missing.
    - Answer `/index.html` and the SPA fallback from that buffer.
    - Pass it through in `deploy/compose.yaml`.
    - Add a README config row and a one-line pointer in `SPEC-http-transport.md`.
  - Acceptance (tests in `tests/http/portal-notice.test.ts` and `config.test.ts`):
    - When set, `/`, `/index.html` and a deep link each contain the meta tag exactly once, with the CSP and headers unchanged.
    - When unset, the body is byte-equal to the file.
    - An unknown value is a `ConfigError` that names the variable without echoing the value.
    - A missing `</head>` throws at startup.
  - Verify: the standard verify, plus `test:integration`.
  - Files: `src/http/config.ts`, `src/http/static-ui.ts`, `src/http/app.ts`, `tests/http/portal-notice.test.ts`, `tests/http/config.test.ts`, `deploy/compose.yaml`, `README.md`, `SPEC-http-transport.md`.

- [x] **Task E4: The notice in the UI (X16)** (S)
  - **Result (2026-11-27):**
    - **`src/notice.ts`:** `readNotice(doc)` returns a kind from `NOTICE_KINDS` (`["sandbox-demo"]`) or `null`. The match is exact and case-sensitive, and the page never shows the meta tag's own text.
    - **Messages:** a typed `notices: Record<NoticeKind, string>` in `Messages`, with the approved en and es texts.
    - **`App`:** reads the notice once in a `useState` initializer, and renders `<p class="notice" role="note">` with the warning icon as the first child of `<main>`, before the header.
    - **`.notice`:** uses `--warn-bg` and `--warn-text`, the pair U19 already tests. There are no new tokens or literals.
    - **Spec pointer:** a short "Change from SPEC-exposure (X16)" section in `SPEC-portal-ui.md`.
    - **Tests:** `tests/notice.test.tsx`, 11 tests:
      - `readNotice` for a known kind, no meta tag, an unknown value, a different case, an empty value, and a missing `content` attribute;
      - the exact en text, as a note before the `h1`, with a decorative icon;
      - the exact es text;
      - the language toggle switching it both ways;
      - nothing rendered without a meta tag or with an unknown value.
    - **Mutation checks:**

      | Mutation                       | Failing tests |
      | ------------------------------ | ------------- |
      | No validation of the value     | 3             |
      | English text only              | 2             |
      | Notice placed after the header | 1             |

    - **Existing tests edited:** none.
    - **Verify:** `npm run ui:test` 322 passed (was 311), 100% of lines, and `check:build` ok.
  - Description:
    - Add `readNotice(doc)` in `portal-ui/src/notice.ts`, plus `m.notice` in `Messages`, en and es, with the approved wording.
    - `App` reads it once and renders `<p className="notice" role="note">` above the header.
    - Style the notice with the warning tokens.
    - Add a one-line pointer in `SPEC-portal-ui.md`.
  - Acceptance (`portal-ui/tests/notice.test.tsx`):
    - The exact en and es text shows, and switches with the language toggle.
    - With no meta tag, or an unknown value, nothing renders.
    - The notice has `role="note"` and comes before the `h1` in DOM order.
    - The token and contrast tests and `check:build` still pass, and coverage stays at 100% of lines.
  - Verify: `npm run ui:test`.
  - Files: `portal-ui/src/notice.ts`, `portal-ui/src/App.tsx`, `portal-ui/src/i18n/{messages,en,es}.ts`, `portal-ui/src/styles.css`, `portal-ui/tests/notice.test.tsx`, `SPEC-portal-ui.md`.

- [x] **Checkpoint A:** the three suites are green. You check the Compose stack at `https://localhost:8443` with `PORTAL_NOTICE=sandbox-demo` in en and es, light and dark, then once without the variable.
  - **Result (2026-11-27):**
    - **Suites:** `npm test` 735, `npm run test:integration` 121 and `npm run ui:test` 322, all green.
    - **With the notice:** the Compose stack was rebuilt with `PORTAL_NOTICE=sandbox-demo`. `/`, `/index.html` and a deep link each carried the tag once, with the CSP present. The user checked the notice in en and es, light and dark: "notice looks fine in both".
    - **Without it:** the app was restarted with the variable unset. It was unset inside the container, no page carried the tag, and `/` was byte-identical to the built `index.html`.

- ~~**Task E5: Kill-switch logic**~~: dropped in revision 1 (2026-11-27). The native Cloud Run spend cap replaces it (SPEC-exposure X11).

## Phase 2: Scripts

- [x] **Task E6: Deploy scripts and README draft (X5, X7–X11, X14, X17)** (M)
  - **Result (2026-11-27):**
    - **`deploy/cloudrun/`:** `env.example` (names only), `common.sh`, and the scripts `guard.sh`, `build-push.sh`, `migrate.sh`, `purge.sh`, `deploy.sh` and `teardown.sh`. Each `--help` prints the script's header, including what it touches.
    - **How they behave:**
      - Every command that changes something goes through `run`, which prints it first, shell-quoted. `DRY_RUN=1` prints only, and read-only lookups find nothing then, so the dry run shows the full first-run path.
      - No secret is ever an argument or printed.
      - Each script is safe to re-run: it checks before it creates.
      - `teardown.sh` needs `--yes`.
    - **The image:** tagged with the commit (12 hex characters). The scripts refuse uncommitted changes.
    - **`purge.sh`** uses the tag `deploy.sh` last recorded (`.deployed-tag`, gitignored), so a cron run doesn't depend on what's checked out.
    - **`deploy.sh`:**
      - Creates a dedicated service account that can read only the two secrets.
      - Sets the X5 shape, plus `--no-cpu-boost`.
      - Puts the env in an `--env-vars-file`, because a CIDR list in `HTTP_TRUST_PROXY` would break `--set-env-vars` on its commas.
      - Sets `PUBLIC_BASE_URL` to the deterministic `https://<service>-<project number>.<region>.run.app` and writes it to `.public-url` (gitignored). The README says to share that one, because H7 gives 403 on the hash-based URL.
    - **The spend cap:** set by console steps that `guard.sh` prints. The `gcloud` support for it isn't confirmed.
    - **Spec fix:** `purge.sh` runs as the **app** user, from its own `purge.env`, because the migration user has no `DELETE` (README "Database setup"). X8, X10, the config table and the Boundaries in `SPEC-exposure.md` are corrected.
    - **README:** a draft "Demo deployment (Cloud Run)" section: what each script does; the one-time setup (tools, settings, guards, TiDB SQL for the database and both users, secrets via files and `read -s`, the two local env files); deploying and redeploying; the daily purge cron line; costs and what could still be charged; lifting the spend cap; teardown; and a note for demo users.
    - **ShellCheck 0.11.0** (`koalaman/shellcheck:stable`, `-x -P SCRIPTDIR`): clean after adding `source=` and `shell=` directives and two documented SC2034 disables in `common.sh`.
    - **Dry runs** of all six scripts with placeholder settings (removed afterwards) printed the expected commands: 58 lines, kept outside the repo.
    - **Not verified yet:** none of the `gcloud` commands has run, because `gcloud` isn't installed here. Their flags are from Google's documentation as summarized in E1, and E7 is their first real run, after your review.
  - Description:
    - Add `deploy/cloudrun/env.example` and gitignore its `.env`.
    - `common.sh` loads and checks the names.
    - `build-push.sh` builds and pushes the image to Artifact Registry in `us-east4`.
    - `guard.sh` sets up:
      - the spend cap at $1 gross per month on Cloud Run;
      - the project budget at $1 net, alerting at 1%, 50% and 100%;
      - the `_Default` sink exclusion;
      - the registry with a cleanup policy that keeps 2 images.

      If `gcloud` can't manage the spend cap, the script prints the console steps instead.

    - `migrate.sh` and `purge.sh` run `docker run` of the image with the local migrate env file, refusing a file with loose permissions.
    - `deploy.sh` creates or updates the service with the spec's settings and secret references.
    - `teardown.sh` deletes the service, images and secrets.
    - Every script uses `set -euo pipefail`, is safe to re-run, prints the actions it takes, and never prints secret values.
    - Draft the README's "Demo deployment (Cloud Run)" section, including lifting the spend cap, the purge cron line and the demo-user note.
  - Acceptance: `shellcheck` is clean, and each script's `--help` lists what it touches.
  - Verify: `docker run --rm -v "$PWD:/mnt" koalaman/shellcheck deploy/cloudrun/*.sh` (I'll ask before the first pull).
  - Files: `deploy/cloudrun/{env.example,common.sh,build-push.sh,guard.sh,migrate.sh,purge.sh,deploy.sh,teardown.sh}`, `.gitignore`, `README.md`.

- [ ] **Checkpoint B:** you review every script and the README draft. Nothing has run against Google Cloud yet.

## Phase 3: Live

- [ ] **Task E7: Cost guard live (X11, X7 exclusion, X17 figures)** (M)
  - Description:
    - You install `gcloud`, run `gcloud auth login`, create the project, link billing, and fill in `deploy/cloudrun/.env`.
    - Run `guard.sh`, or follow its console steps.
    - Confirm the free-tier figures and the price tier of `us-east4` in the console and on the pricing pages.
    - Live cap check: if Google allows it, set a temporary $0.01 cap once the service exists (in E8) and see the service pause; otherwise record that it couldn't be tested.
  - Acceptance:
    - The spend cap and the budget exist with the spec's values.
    - The exclusion exists.
    - The figures are confirmed, or differences are brought back to you.
  - Verify: console screenshots or `gcloud … describe` output with no secrets, recorded here.
  - Files: `README.md` (corrections only), `tasks/todo.md`.

- [ ] **Task E8: Demo live (X3, X5–X13, X17)** (M)
  - Description:
    - You create the demo database and its two users on TiDB, the two Secret Manager secrets, and the local migrate env file.
    - Run `build-push.sh`, `migrate.sh` and `deploy.sh`, with `PUBLIC_BASE_URL` written to a scratchpad file.
    - **First check:** `xbit_whoami` reaches the sandbox from Cloud Run.
    - **X6:** settle `HTTP_TRUST_PROXY`, comparing `clientIp` against your IP from two networks, with a spoofed `X-Forwarded-For`.
    - **X7:** you run the Logs Explorer search, including error reporting.
    - **X11:** the live cap check, if allowed.
    - **X12:** time the cold start after 30 or more minutes idle.
    - **X13:** run the Inspector smoke (25 tools, `xbit_whoami`, `xbit_list_cases`, revoke then 404).
    - **X10:** run `purge.sh` once.
    - **X17:** check each limit.
  - Acceptance: each X id above has its result recorded here, and none failed.
  - Verify: as listed. The URL and token are read from files, and the token is redacted in all output.
  - Files: `deploy/cloudrun/env.example` (the final `HTTP_TRUST_PROXY`), `README.md` (corrections), `tasks/todo.md`.

- [ ] **Checkpoint C:** the spend cap and budget are set, the exclusion is confirmed, and every live check passed. The demo URL can now be shared.

- [ ] **Task E9: Docs and close (X1, X14)** (S)
  - Description:
    - Finalize the README section.
    - Mark the spec, key-vault Amendment 1 and the map done.
    - Archive the plan and the task list.
    - Two follow-ups can only be checked later; they're recorded under "Follow-ups" in the archived task list and in the spec:
      - X13's second-day URL check;
      - Success Criterion 3, a $0.00 first full month.
  - Acceptance: the suites are green, and no stale links remain.
  - Verify: the standard verify, plus Prettier and `grep` for `tasks/plan.md` links.
  - Files: `README.md`, `SPEC-exposure.md`, `SPEC-key-vault.md`, `CAPABILITIES.md`, `tasks/archive/exposure-{plan,todo}.md`.
