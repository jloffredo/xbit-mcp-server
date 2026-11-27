# Plan: exposure (free public demo)

Spec: [`SPEC-exposure.md`](../SPEC-exposure.md) (approved 2026-11-27, revision 1 after E1) · Also: [`SPEC-key-vault.md`](../SPEC-key-vault.md) Amendment 1 · Tasks: [`todo.md`](todo.md) · Map: [`CAPABILITIES.md`](../CAPABILITIES.md)

**Revision 1 (2026-11-27, after E1):**

- The custom kill switch (old E5) is dropped in favor of Google's native Cloud Run spend cap.
- Migrate and purge run from your machine, so there are no Cloud Run jobs, Scheduler or Pub/Sub.
- A new task, K1, implements key-vault Amendment 1 (stale pooled connections) before E2's run against TiDB.
- The region is `us-east4`.

## Approach

There are three kinds of work, and they're done in this order:

1. **Repo-only code, with no cloud account needed** (E1, K1, E2–E4): the vendor facts (done), the key-vault connection fix, TiDB compatibility, and the portal notice on the server and in the UI. Each piece is testable locally and lands on `main` on its own.
2. **Scripts** (E6): the `deploy/cloudrun/` scripts and the README draft. You review them before anything runs against Google Cloud.
3. **Live work, in a safe order** (E7–E9):
   - the cost guard goes in first, while there's nothing billable yet;
   - then the demo itself;
   - then the manual checks, docs and close.

## Dependency graph

```
E1 facts (done) ──▶ K1 key-vault A13–A15 ──▶ E2 integration vs TiDB (X4, incl. A13–A14 + 360 s idle)
E3 server notice (X15) ──▶ E4 UI notice (X16) ──▶ Checkpoint A
E1 ──▶ E6 scripts + README draft ──▶ Checkpoint B (your review)
E6 ──▶ E7 guard live (X11 spend cap + budget, X7 exclusion) ──▶ E8 demo live (X5–X13, X17) ──▶ Checkpoint C ──▶ E9 docs + close
E2 ────────────────────────────────────────────▲ (E8 needs X4 green)
```

E3 and E4 don't depend on K1 or E2. I'll do K1 first, because E2 needs it and needs you to create the TiDB instance. While you do that, I'll work on E3 and E4.

## Key decisions in the plan (not new requirements)

- **Connection handling (K1).**
  - **Taking connections:** `MysqlVaultStore` stops calling `pool.query` directly. One private helper takes a connection with `getConnection` and applies A13's staleness check, keyed on the underlying connection object in a `WeakMap` of first-seen and last-released times. It destroys a connection on a connection-level error. It retries once where A14 allows.
  - **Transactions:** `#transaction` notes whether `COMMIT` was sent, so a failure during it isn't retried.
  - **Clock:** an optional `now` is passed in through `createMysqlVaultStore`'s options, for the unit tests only.
  - **Fake pool:** the unit tests use a small fake pool in `tests/vault/` that implements just the `getConnection`, `query`, `beginTransaction`, `commit`, `rollback`, `release` and `destroy` the store uses.
- **Integration tests against an external DB (E2).** `tests/integration/global-setup.ts` gets one switch: when `VAULT_TEST_EXTERNAL_DB_URL` (and its root URL) is set, it skips Docker and cert generation, and provides those URLs instead.
  - Tests that need Docker get skipped in that mode: they pause the container, or use the no-TLS server or the private CAs. Each is listed in the task result.
  - The 360 s idle test runs only when `VAULT_TEST_SLOW=1`.
  - The URLs come from a scratchpad env file that you fill in. I never see them printed.
- **Notice wiring (E3).**
  - **Config:** `HttpConfig` gains `portalNotice?: "sandbox-demo"`, and `staticUi(dir, notice?)`.
  - **Bad values:** an unknown value is a `ConfigError`. An empty `PORTAL_NOTICE` is treated the way the config already treats other empty optional variables (checked in E3, not assumed).
  - **Paths:** `/index.html` is answered from memory too, so express.static never serves the plain file when a notice is set.
  - **Compose:** `deploy/compose.yaml` passes `PORTAL_NOTICE` through, so Checkpoint A can be seen locally.
- **UI notice (E4).** A pure `readNotice(doc)` reads the meta tag and returns a known kind or `null`. `App` calls it once, through `useState`'s initializer, before the first render. There's no new token, because the notice uses `--warn-bg` and `--warn-text`.
- **Local maintenance (E6).** `migrate.sh` and `purge.sh` run `docker run --rm --env-file <file> <image> node dist/vault/…js`.
  - **The image:** the one `build-push.sh` built, by tag.
  - **The env file:** a `chmod 600` file outside the repo (`~/.config/xbit-demo/migrate.env` by default). The scripts refuse to run if it's readable by group or others.
  - **Cron:** the README shows a daily entry for `purge.sh`.
- **Guard (E6, E7).** `guard.sh` creates or updates:
  - the Cloud Run spend cap at $1 gross per month;
  - the project budget at $1 net, with all credits subtracted, alerting at 1%, 50% and 100%;
  - the `_Default` sink exclusion for `run.googleapis.com/requests`;
  - the Artifact Registry repository with a cleanup policy that keeps 2 images.

  If `gcloud` can't manage spend caps (it's a recently added feature), the script prints the console steps instead, and E7 does them by hand.

- **Tools.** `gcloud` and `shellcheck` aren't installed here.
  - **`gcloud`:** you install the Google Cloud CLI and run `gcloud auth login` yourself; I'll suggest the `! …` commands.
  - **`shellcheck`:** it runs from the `koalaman/shellcheck` Docker image, with nothing installed. I'll ask before the first pull.
- **Secrets.** You create secret values with `gcloud secrets versions add … --data-file=-`, typing or piping them yourself. The scripts only refer to secrets by name.

## Risks and mitigations

| Risk                                                                                       | Where found | Mitigation                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TiDB drops idle connections (340 s) and long-lived ones (30 min)                           | E1 (found)  | K1 (key-vault A13–A14), proven in Docker by killing connections, and on TiDB by the 360 s idle test.                                                                                         |
| TiDB's `ENUM`, `DATETIME(3)`, `BINARY`, multi-statements or the grants behave differently  | E2          | E2 runs the real suite against TiDB before anything is deployed. If something fails, the fix is another key-vault amendment, which needs your approval.                                      |
| TiDB Starter's root user can't create test databases                                       | E2          | Fall back to one fixed database, and the result lists the tests skipped because of that.                                                                                                     |
| The DCM sandbox refuses connections from Google Cloud IPs                                  | E8 (first)  | `xbit_whoami` is the first live check. If it fails, stop and decide together.                                                                                                                |
| `X-Forwarded-For` on Cloud Run doesn't have the hop count we expect                        | E8          | Deploy with a candidate value, compare `clientIp` to your real IP from two networks, and check that a spoofed header doesn't change it. The value goes in config only.                       |
| The spend cap can't be set as low as $0.01 for the live check, or `gcloud` can't manage it | E7          | Set it in the console. If the low test cap isn't allowed, record that the cap was configured but couldn't be tested live, as the spec allows. The $1 alert budget stays as the second layer. |
| Free-tier figures from search summaries are out of date                                    | E7          | Confirm each figure in the console and the pricing pages while setting up. Stop and bring it back to you if one differs materially.                                                          |
| A token reaches Google's logs some other way                                               | E8          | X7's Logs Explorer search, done by you, plus the app's existing leak guard. Error reporting and traces get the same search.                                                                  |

## Checkpoints

- **A (after E4):** `npm test`, `npm run ui:test` and `npm run test:integration` (Docker) are green. You view the Compose stack with `PORTAL_NOTICE=sandbox-demo` in both languages and both themes, and once without it.
- **B (after E6):** you read every script and the README draft before anything touches Google Cloud. `shellcheck` is clean.
- **C (after E8):** X5–X13 and X17 are recorded, the spend cap and budget are set, and the log exclusion is confirmed. Only then is the demo URL given to anyone.

## Out of scope

- A production deployment.
- A custom domain.
- CI/CD.
- Monitoring beyond the budget and the request log.
- A second notice value.
- Any key-vault change beyond Amendment 1.
