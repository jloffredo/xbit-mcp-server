# Plan: exposure (free public demo)

Spec: [`SPEC-exposure.md`](../SPEC-exposure.md) (approved 2026-11-27) · Tasks: [`todo.md`](todo.md) · Map: [`CAPABILITIES.md`](../CAPABILITIES.md)

## Approach

There are three kinds of work, and they're done in this order:

1. **Repo-only code, with no cloud account needed** (E1–E5): checks on vendor facts, TiDB compatibility, the portal notice on the server and in the UI, and the kill switch's logic. Each piece is testable locally and lands on `main` on its own.
2. **Scripts** (E6): the `deploy/cloudrun/` scripts and the README draft. You review them before anything runs against Google Cloud.
3. **Live work, in a safe order** (E7–E9):
   - the cost guard goes in first, while there's nothing billable to protect yet;
   - then the demo itself;
   - then the manual checks, docs and close.

The guard goes first so that the kill switch's real test fires against a project with nothing deployed. Detaching billing there costs nothing, and re-enabling it follows the README's own steps, which tests the docs too.

## Dependency graph

```
E1 vendor facts + TiDB notes ──▶ E2 integration vs TiDB (X4)
E3 server notice (X15) ──▶ E4 UI notice (X16) ──▶ Checkpoint A
E5 kill switch logic ──┐
E1 ────────────────────┴─▶ E6 scripts + README draft ──▶ Checkpoint B (your review)
E6 ──▶ E7 guard live (X11, X7 exclusion) ──▶ E8 demo live (X5–X13, X17) ──▶ Checkpoint C ──▶ E9 docs + close
E2 ─────────────────────────────────────────▲ (E8 needs X4 green)
```

E3–E5 don't depend on E1 or E2 and can run in any order. They're listed in the order I'd do them.

## Key decisions in the plan (not new requirements)

- **Integration tests against an external DB (E2).** `tests/integration/global-setup.ts` gets one switch: when `VAULT_TEST_EXTERNAL_DB_URL` (and its root URL) is set, it skips Docker and cert generation, and provides those URLs instead.
  - Tests that need Docker get skipped in that mode: they pause the container, or use the no-TLS server or the private CAs. Each is listed in the task result.
  - The URLs come from a scratchpad env file that you fill in. I never see them printed.
- **Notice wiring (E3).**
  - **Config:** `HttpConfig` gains `portalNotice?: "sandbox-demo"`, and `staticUi(dir, notice?)`.
  - **Bad values:** an unknown value is a `ConfigError`. An empty `PORTAL_NOTICE` is treated the way the config already treats other empty optional variables (checked in E3, not assumed).
  - **Paths:** `/index.html` is answered from memory too, so express.static never serves the plain file when a notice is set.
  - **Compose:** `deploy/compose.yaml` passes `PORTAL_NOTICE` through, so Checkpoint A can be seen locally.
- **UI notice (E4).** A pure `readNotice(doc)` reads the meta tag and returns a known kind or `null`. `App` calls it once, through `useState`'s initializer, before the first render. There's no new token, because the notice uses `--warn-bg` and `--warn-text`.
- **Kill switch (E5).**
  - **Code:** `deploy/cloudrun/kill-switch/server.mjs` uses `node:http` and global `fetch`, with no npm packages. Tests use `node:test`, run by a new root script, `test:kill-switch`.
  - **Responses:**
    - a malformed or under-threshold message gets 204, which acknowledges it so Pub/Sub doesn't retry;
    - a failed detach gets 500, so Pub/Sub retries.
  - **Settings:** `DRY_RUN=1` logs the decision and calls nothing. The project id comes from the metadata server.
  - **Threshold:** what counts as "a cost that would be charged" depends on how the budget reports credits. E1 settles this from Google's docs before E5 encodes it.
- **Tools.** `gcloud` and `shellcheck` aren't installed here.
  - **`gcloud`:** you install the Google Cloud CLI and run `gcloud auth login` yourself; I'll suggest the `! …` commands.
  - **`shellcheck`:** it runs from the `koalaman/shellcheck` Docker image, with nothing installed. I'll ask before the first pull.
- **Secrets.** You create secret values with `gcloud secrets versions add … --data-file=-`, typing or piping them yourself. The scripts only refer to secrets by name.

## Risks and mitigations

| Risk                                                                                | Where found   | Mitigation                                                                                                                                                             |
| ----------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TiDB's `GET_LOCK`, `ENUM`, `SELECT … FOR UPDATE` or the grants behave differently   | E1 (docs), E2 | E2 runs the real suite against TiDB before anything is deployed. If something fails, the fix is a key-vault amendment, which needs your approval.                      |
| TiDB Starter usernames carry a prefix, or its root user can't create test databases | E1, E2        | Use the prefixed names. If needed, the external mode runs against one fixed database, and the result lists the tests skipped because of that.                          |
| The DCM sandbox refuses connections from Google Cloud IPs                           | E8 (first)    | `xbit_whoami` is the first live check. If it fails, stop and decide together, for example by moving regions or asking DCM.                                             |
| `X-Forwarded-For` on Cloud Run doesn't have the hop count we expect                 | E8            | Deploy with a candidate value, compare `clientIp` to your real IP from two networks, and check that a spoofed header doesn't change it. The value goes in config only. |
| Budget notifications count free-tier usage as cost, so the switch fires on $0 days  | E1, E7        | E1 reads how `costAmount` treats credits, and E5 encodes that rule. E7's dry-run messages show the real figures before the switch is armed.                            |
| Pub/Sub push to a Cloud Run service that requires authentication                    | E7            | A push subscription with an OIDC service account, which is Google's documented pattern. Tested with a published test message in dry-run.                               |
| Free-tier terms differ from what the searches found                                 | E1            | E1 rechecks on vendor pages. If something material changed, such as Cloud Run losing its free allowance, I stop and bring it back to you before E6.                    |
| A token reaches Google's logs some other way                                        | E8            | X7's Logs Explorer search, done by you, plus the app's existing leak guard. Error reporting and traces get the same search.                                            |

## Checkpoints

- **A (after E4):** `npm test`, `npm run ui:test` and `npm run test:integration` (Docker) are green. You view the Compose stack with `PORTAL_NOTICE=sandbox-demo` in both languages and both themes, and once without it.
- **B (after E6):** you read every script and the README draft before anything touches Google Cloud. `shellcheck` is clean.
- **C (after E8):** X5–X13 and X17 are recorded, the kill switch is armed, and the log exclusion is confirmed. Only then is the demo URL given to anyone.

## Out of scope

- A production deployment.
- A custom domain.
- CI/CD.
- Monitoring beyond the budget and the request log.
- A second notice value.
- Any key-vault change: if E2 shows one is needed, it becomes a separate amendment.
