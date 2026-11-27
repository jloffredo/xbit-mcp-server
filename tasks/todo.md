# Tasks: exposure (free public demo)

Spec: [`SPEC-exposure.md`](../SPEC-exposure.md) · Plan: [`plan.md`](plan.md) · Map: [`CAPABILITIES.md`](../CAPABILITIES.md)

**Standard verify for code tasks:**

- `npm run typecheck && npm test` (687 tests today);
- `npm run ui:test` (311 tests, 100% lines) when `portal-ui/` changes;
- `npm run test:integration` when `src/http/` wiring changes.

Any edit to an existing test is listed in the task result, with the reason. Tests are named with the spec's ids (`X15: …`).

**For live tasks:**

- Secrets, tokens and MCP URLs stay in files and are never printed.
- Each new Google Cloud or TiDB resource is confirmed with you before it's created.

---

## Phase 1: Facts and code (no cloud account needed)

- [ ] **Task E1: Recheck vendor facts; TiDB compatibility notes** (S)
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

- [ ] **Task E2: Integration suite against TiDB (X4)** (M)
  - Description:
    - Add the external-DB mode to `tests/integration/global-setup.ts`, plus whatever `db.ts` needs. It's controlled by `VAULT_TEST_EXTERNAL_DB_URL` and `VAULT_TEST_EXTERNAL_ROOT_URL`.
    - Skip the Docker-only tests in that mode, each one named.
    - Add the concurrent double `db:migrate` check, if it's not already covered.
    - You create a TiDB Starter instance with no payment method and put the two URLs in a scratchpad env file. I run the suite with them loaded from the file.
  - Acceptance:
    - The suite passes against TiDB, with TLS verified.
    - Two concurrent migrate runs apply the schema once.
    - The Docker-mode suite is unchanged and still green.
  - Verify: `npm run test:integration` (Docker), then the same with the env file loaded.
  - Files: `tests/integration/global-setup.ts`, `tests/integration/db.ts`, possibly one test file, and the README's development section.

- [ ] **Task E3: `PORTAL_NOTICE` on the server (X15)** (S)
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

- [ ] **Task E4: The notice in the UI (X16)** (S)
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

- [ ] **Checkpoint A:** the three suites are green. You check the Compose stack at `https://localhost:8443` with `PORTAL_NOTICE=sandbox-demo` in en and es, light and dark, then once without the variable.

- [ ] **Task E5: Kill-switch logic (X11)** (S)
  - Description:
    - Write `deploy/cloudrun/kill-switch/server.mjs`:
      - `node:http` on `$PORT` serves a Pub/Sub push endpoint that decodes the envelope;
      - it applies E1's threshold rule;
      - a failed detach answers 500;
      - `DRY_RUN=1` logs the decision only.
    - Detaching is a `PUT` to `cloudbilling.googleapis.com/v1/projects/{id}/billingInfo` with an empty `billingAccountName`, using a metadata-server token.
    - It logs one JSON line per message: the decision, the amount and the currency, and nothing else.
    - Add a `Dockerfile` (node:22-alpine, non-root) and `server.test.mjs` (`node:test`, stubbed `fetch`), plus a root `test:kill-switch` script.
  - Acceptance:
    - The tests cover every path: under the threshold, over it, dry-run, a malformed body, a non-POST method, and a detach that fails and returns 500.
    - No npm dependencies.
  - Verify: `npm run test:kill-switch`, then `docker build deploy/cloudrun/kill-switch`.
  - Files: `deploy/cloudrun/kill-switch/{server.mjs,server.test.mjs,Dockerfile}`, `package.json`.

## Phase 2: Scripts

- [ ] **Task E6: Deploy scripts and README draft (X5, X7–X10, X14, X17)** (M)
  - Description:
    - Add `deploy/cloudrun/env.example` and gitignore its `.env`.
    - `common.sh` loads and checks the names.
    - `build-push.sh` builds and pushes both images, with a registry cleanup policy that keeps 2.
    - `guard.sh` sets up:
      - the budget at $1 with 50% and 100% alerts;
      - the Pub/Sub topic;
      - the kill-switch service and its service account;
      - the push subscription with OIDC;
      - the `_Default` sink exclusion.
    - `migrate.sh` creates or updates the migrate job, runs it and waits.
    - `deploy.sh` creates or updates the service with the spec's settings and secret references, the purge job, and its daily Scheduler trigger.
    - `teardown.sh` deletes all of it.
    - Every script uses `set -euo pipefail`, is safe to re-run, prints the actions it takes, and never prints secret values.
    - Draft the README's "Demo deployment (Cloud Run)" section, including re-enabling billing and the demo-user note.
  - Acceptance: `shellcheck` is clean, and each script's `--help` lists what it touches.
  - Verify: `docker run --rm -v "$PWD:/mnt" koalaman/shellcheck deploy/cloudrun/*.sh` (I'll ask before the first pull).
  - Files: `deploy/cloudrun/{env.example,common.sh,build-push.sh,guard.sh,migrate.sh,deploy.sh,teardown.sh}`, `.gitignore`, `README.md`.

- [ ] **Checkpoint B:** you review every script and the README draft. Nothing has run against Google Cloud yet.

## Phase 3: Live

- [ ] **Task E7: Cost guard live (X11, X7 exclusion)** (M)
  - Description:
    - You install `gcloud`, run `gcloud auth login`, create the project, link billing, and fill in `deploy/cloudrun/.env`.
    - Run `build-push.sh` for the kill-switch image only, then `guard.sh`.
    - Publish a test budget message with the kill switch in dry-run, and read its log line.
    - Then fire it for real with nothing else deployed: billing gets detached; re-enable it following the README draft.
    - Leave it armed, with dry-run off.
  - Acceptance:
    - The dry run logs the expected decision.
    - The real fire detaches billing, which you see in the console, and re-enabling it works from the README's steps alone.
    - The budget alerts are set, and the exclusion exists.
  - Verify: the kill-switch log lines and the console's billing page, recorded here.
  - Files: `README.md` (corrections only), `tasks/todo.md`.

- [ ] **Task E8: Demo live (X3, X5–X10, X12, X13, X17)** (M)
  - Description:
    - You create the demo database and its two users on TiDB, and the three secrets.
    - Run `build-push.sh`, `migrate.sh` and `deploy.sh`, with `PUBLIC_BASE_URL` written to a scratchpad file.
    - **First check:** `xbit_whoami` reaches the sandbox from Cloud Run.
    - **X6:** settle `HTTP_TRUST_PROXY`, comparing `clientIp` against your IP from two networks, with a spoofed `X-Forwarded-For`.
    - **X7:** you run the Logs Explorer search, including error reporting.
    - **X12:** time the cold start after 30 or more minutes idle.
    - **X13:** run the Inspector smoke (25 tools, `xbit_whoami`, `xbit_list_cases`, revoke then 404).
    - **X10:** run the purge job once by hand.
    - **X17:** check each limit.
  - Acceptance: each X id above has its result recorded here, and none failed.
  - Verify: as listed. The URL and token are read from files, and the token is redacted in all output.
  - Files: `deploy/cloudrun/env.example` (the final `HTTP_TRUST_PROXY`), `README.md` (corrections), `tasks/todo.md`.

- [ ] **Checkpoint C:** the guard is armed, the exclusion is confirmed, and every live check passed. The demo URL can now be shared.

- [ ] **Task E9: Docs and close (X1, X14)** (S)
  - Description:
    - Finalize the README section.
    - Mark the spec and the map done.
    - Archive the plan and the task list.
    - Two follow-ups can only be checked later; they're recorded under "Follow-ups" in the archived task list and in the spec:
      - X13's second-day URL check;
      - Success Criterion 3, a $0.00 first full month.
  - Acceptance: the suites are green, and no stale links remain.
  - Verify: the standard verify, plus Prettier and `grep` for `tasks/plan.md` links.
  - Files: `README.md`, `SPEC-exposure.md`, `CAPABILITIES.md`, `tasks/archive/exposure-{plan,todo}.md`.
