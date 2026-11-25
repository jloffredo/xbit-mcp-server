# Tasks: key-vault

Spec: [`SPEC-key-vault.md`](../../SPEC-key-vault.md) · Plan: [`plan.md`](key-vault-plan.md) · Map: [`CAPABILITIES.md`](../../CAPABILITIES.md)

Standard verify for every task: `npm run typecheck && npm test`. Tasks that touch MySQL, migrations or the harness also run `npm run test:integration`.

---

## Phase 1: Risk first and pure logic

- [x] **Task 1: Integration harness: MySQL 8.4 over verified TLS in Docker** (M)
  - Description:
    - Install `mysql2`.
    - Add `compose.test.yaml` with two services:
      - `mysql`: `mysql:8.4` on tmpfs, port `127.0.0.1::3306`, using the generated server cert and key, with `require_secure_transport=ON`.
      - `mysql-notls`: TLS disabled.
    - Add `vitest.integration.config.ts` with a `globalSetup` (`tests/integration/global-setup.ts`) that:
      - generates a CA and a server cert (SAN `localhost`, `127.0.0.1`) with `openssl` into `tests/integration/.certs/`;
      - runs `docker compose up -d --wait`;
      - reads the host ports with `docker compose port`;
      - exports `VAULT_TEST_DB_URL`, `VAULT_TEST_DB_TLS_CA` and `VAULT_TEST_NOTLS_DB_URL`;
      - runs `compose down -v` in teardown.
    - Add the `test:integration` script, gitignore `tests/integration/.certs/`, and add the new config to `tsconfig.json` `include`.
  - Acceptance:
    - A smoke test connects with `ssl: { ca, rejectUnauthorized: true }` and `SHOW STATUS LIKE 'Ssl_version'` returns a TLS version.
    - Connecting to `mysql-notls` with `ssl` set fails, and connecting to `mysql` with the wrong CA fails.
    - `npm test` still runs with no Docker and doesn't pick up integration tests.
    - The containers and volumes are gone after the run: `docker compose -f compose.test.yaml ps -a` is empty.
  - Verify: `npm run test:integration`; `npm test`; `git status --ignored` shows `.certs/` as ignored
  - Files: `package.json`, `compose.test.yaml`, `vitest.integration.config.ts`, `tests/integration/global-setup.ts`, `tests/integration/tls.smoke.test.ts` (plus one-line `.gitignore` and `tsconfig.json` edits)
  - Depends on: none
  - Done 2026-11-24. Differs from the plan: connection details reach tests through Vitest `provide`/`inject` (`vaultTestDbUrl`, `vaultTestNoTlsDbUrl`, `vaultTestCaPath`, `vaultTestOtherCaPath`) rather than env vars, because worker env inheritance isn't guaranteed. `mysql-notls` disables TLS with `--tls-version=` (empty). Added a 4th check: the TLS server rejects plaintext clients.

- [x] **Task 2: `crypto.ts`: master key ring and AES-256-GCM seal/open** (S)
  - Description:
    - `parseMasterKeyRing(value)` parses `id:base64[,id:base64…]`. The first entry is active. Ids must be unique integers 1–65535, and each key must decode to exactly 32 bytes.
    - `seal(ring, plaintext, aad)` returns `{ ciphertext, iv, tag, masterKeyId }` using a fresh 12-byte IV.
    - `open(ring, sealed, aad)` throws `VaultIntegrityError` on authentication failure or an unknown key id.
    - `aadFor(dcmUserId)` returns `"xbit-key-vault:v1:" + id`.
    - The error classes (`VaultInputError`, `VaultIntegrityError`, `VaultUnavailableError`) are defined in `src/vault/errors.ts`, with fixed messages and an optional `cause`.
  - Acceptance:
    - A round trip works. Flipping one bit of the ciphertext, IV or tag throws `VaultIntegrityError`. A wrong AAD (another user id) throws. An unknown key id throws.
    - Two seals of the same plaintext produce different IVs and ciphertexts. A ring with a previous key opens data sealed with that key.
    - Bad ring strings (wrong length, duplicate id, id 0, empty, non-base64) are rejected, and the message never includes the key material.
  - Verify: `npm test -- tests/vault/crypto.test.ts`
  - Files: `src/vault/crypto.ts`, `src/vault/errors.ts`, `tests/vault/crypto.test.ts`
  - Depends on: none
  - Done 2026-11-24. `MasterKeyRing` is a class that keeps the keys in a private field and hides them from `inspect`, `JSON.stringify` and `String`. Mutation checks: a constant IV is caught. Removing the tag/IV length checks is caught on Node 22.12 (it accepts 4-byte GCM tags without `authTagLength`) but not on Node 26, which rejects short tags itself.

- [x] **Task 3: `token.ts` and `config.ts`** (S)
  - Description:
    - `generateToken()` returns `xbv1_` + base64url(32 random bytes). `hashToken(t)` returns a 32-byte SHA-256 `Buffer`. `isWellFormedToken(t)` checks `/^xbv1_[A-Za-z0-9_-]{43}$/`.
    - `loadVaultConfig(env)` uses zod, as in `src/config.ts`:
      - `VAULT_DB_URL` (a `mysql:` URL), `VAULT_DB_TLS` (`required` by default, or `off`), `VAULT_DB_TLS_CA` (an optional path that must be readable), `VAULT_DB_POOL_SIZE` (default 10);
      - `VAULT_MASTER_KEYS` (via `parseMasterKeyRing`), `VAULT_INACTIVITY_DAYS` (default 180, range 1–3650).
  - Acceptance:
    - Generated tokens are 48 characters and pass the format check. 10,000 generated tokens contain no duplicates. The hash is deterministic and 32 bytes.
    - The config defaults apply, and each invalid or missing variable is named in a single `ConfigError`.
    - No env value (DB URL, password, master key) appears in any error text.
  - Verify: `npm test -- tests/vault/token.test.ts tests/vault/config.test.ts`
  - Files: `src/vault/token.ts`, `src/vault/config.ts`, `tests/vault/token.test.ts`, `tests/vault/config.test.ts`
  - Depends on: 2 (key ring parser)
  - Done 2026-11-24. `loadVaultConfig` reuses `ConfigError` from `src/config.ts` and returns the DB settings already parsed (`host`/`port`/`user`/`password`/`database`, CA as a `Buffer`), not the raw URL. It also rejects query parameters or a fragment in `VAULT_DB_URL`, so something like `?ssl=false` can't quietly override the TLS settings, and rejects `VAULT_DB_TLS_CA` when TLS is off.

### Checkpoint A

- [x] `npm run typecheck && npm test` green
- [x] `npm run test:integration` green (TLS works, TLS-required fails without TLS, wrong CA fails)
- [x] Commit

---

## Phase 2: Vault behavior against the in-memory store

- [x] **Task 4: Store interface, in-memory fake, `createKeyVault` with `upsertKey` and `resolve`** (M)
  - Description:
    - Define the final `VaultStore` interface and row types in `src/vault/store.ts`, with the full method list from `plan.md`.
    - Implement `tests/vault/memory-store.ts`. It must be atomic per method, record audit events, truncate dates to milliseconds and enforce uniqueness on `dcmUserId` and `tokenHash`.
    - In `src/vault/index.ts`, implement `createKeyVault({ store, masterKeys, inactivityDays, now })`:
      - zod checks on inputs;
      - `upsertKey`: seal with AAD, generate the token only for a new entry, call `store.upsert`;
      - `resolve`: format check, then hash lookup, then `open`, then `touch` when older than 5 minutes;
      - `guard()` maps store errors to `VaultUnavailableError({ cause })`.
    - Create `tests/vault/vault-contract.ts` (`runVaultContract(name, makeStore)`) and `tests/vault/vault.memory.test.ts`.
  - Acceptance:
    - A1, A2 and A5 pass in the contract.
    - The memory-store test covers A8: swapping ciphertext between two rows, or changing one byte, makes `resolve` throw `VaultIntegrityError`.
    - A10, partly: `created` and `key_replaced` events are recorded. Calling `resolve` writes no audit event.
    - Invalid `dcmUserId` (0, −1, 1.5, 2³²) and `apiKey` values (empty, 1025 characters) throw `VaultInputError`. A malformed token returns `null` without calling the store (checked with a spy).
  - Verify: `npm test -- tests/vault/`
  - Files: `src/vault/store.ts`, `src/vault/index.ts`, `tests/vault/memory-store.ts`, `tests/vault/vault-contract.ts`, `tests/vault/vault.memory.test.ts`
  - Depends on: 2, 3
  - Done 2026-11-24. Differences from the plan:
    - Row ids are `number`, not `bigint`. They stay far below 2^53, and the MySQL store will read them as numbers.
    - A8 (tampering) and user isolation are in the shared contract suite, not memory-only, so MySQL is held to them too. The suite reaches the underlying data through a `StoreHarness` (`auditEvents`, `swapSealedKeys`, `corruptCiphertext`).
    - The memory store throws "implemented in Task N" for methods whose behavior later tasks add (`replaceToken`, `delete`, `expireIfInactive`, `purgeInactive`, `listNotEncryptedWith`, `reencrypt`).
    - Spec change: `apiKey` is also limited to 2048 UTF-8 bytes, so it fits `VARBINARY(2048)`.
    - Also done: `loadVaultConfig`'s `db` object redacts its password in JSON, `inspect` and `String()`.
    - Mutation checks: each of these is caught by at least one test: constant AAD, token returned on update, driver errors passed through, malformed token reaching the store, no touch throttle, no byte limit, touch before the integrity check.

- [x] **Task 5: `reissueToken`, `revoke`, `status`** (S)
  - Description: `reissueToken` generates a token and calls `store.replaceToken`, returning the token or `null`. `revoke` calls `store.delete`. `status` reads by user id and maps the row to `VaultEntryStatus`, which holds timestamps only.
  - Acceptance:
    - A3: after a reissue the old token resolves to `null` and the new one resolves. Reissuing for an unknown user returns `null`.
    - A4: after `revoke`, the token resolves to `null` and the call returns `true`. A second `revoke` returns `false`.
    - A6: `status` has exactly the keys `createdAt`, `keyUpdatedAt`, `tokenIssuedAt`, `lastUsedAt`, `expiresAt`. `JSON.stringify(status)` doesn't contain the key or the token.
    - A10 complete: `token_reissued` and `revoked` are recorded, and no-op calls record nothing.
  - Verify: `npm test -- tests/vault/`
  - Files: `src/vault/index.ts`, `tests/vault/memory-store.ts`, `tests/vault/vault-contract.ts`
  - Depends on: 4
  - Done 2026-11-24. `status` builds its result field by field, so new row fields can't leak through it. The memory store's `replaceToken` already returns false for inactive rows, per the interface; Task 6 tests that. Mutation checks: each of these is caught: reissue returning a token when nothing was replaced, `status` spreading the whole row, `expiresAt` computed from `createdAt`, the store logging a no-op revoke, the store not logging a reissue, not updating `tokenIssuedAt`, or not replacing the hash.

- [x] **Task 6: Inactivity expiry** (S)
  - Description:
    - Every operation computes `inactiveBefore = now − inactivityDays` and passes it to the store.
    - When `resolve` finds an inactive row, it calls `store.expireIfInactive` and returns `null`.
    - `upsert` and `replaceToken` treat an inactive row as absent, so `upsertKey` writes `expired` and then `created` with a new token.
    - `status` returns `null` for an inactive row, and `expiresAt` is `lastActivity + inactivityDays`.
  - Acceptance:
    - A11: with an injected `now`, the entry resolves at 180 days minus 1 ms. At 180 days plus 1 ms it returns `null`, the entry is gone and an `expired` event exists.
    - Using the URL, replacing the key or reissuing the token each restarts the clock, with `last_used_at` updated at most once every 5 minutes.
    - Calling `upsertKey` on an inactive entry returns `created` with a token different from the old one, and the old token stays dead.
    - `reissueToken` and `status` on an inactive entry return `null`.
  - Verify: `npm test -- tests/vault/`
  - Files: `src/vault/index.ts`, `tests/vault/memory-store.ts`, `tests/vault/vault-contract.ts`
  - Depends on: 5
  - Done 2026-11-24.
    - Spec change (A11): `revoke` on an inactive entry deletes it as `expired`, not `revoked`, and returns `false`. If a concurrent change made the entry active again, it falls through and revokes it normally.
    - No change to the store interface: `revoke` checks inactivity in the vault, then calls `expireIfInactive` or `delete`.
    - The two race branches (`expireIfInactive` declining) are covered with a `RacingStore` subclass in `vault.memory.test.ts`.
    - Mutation checks: each of these is caught: no inactivity check in `resolve`, `<=` instead of `<` at the boundary, last use or reissue not counting as activity, `status` ignoring inactivity, revoking an inactive entry as `revoked`, and ignoring a lost race.

### Checkpoint B

- [x] The full contract suite (A1–A6, A8, A10, A11) passes against the fake; `npm run typecheck && npm test` green
- [x] Review the `KeyVault` API and `VaultStore` interface with the human before writing SQL
- [x] Commit

---

## Phase 3: MySQL

- [x] **Task 7: Migration runner, `0001`/`0002`, `db:migrate`, schema version check** (M)
  - Description:
    - Add `migrations/0001_vault_entries.sql` and `0002_vault_audit_events.sql`, both exactly as written in the spec.
    - `src/vault/migrations.ts` provides `applyMigrations(pool, dir)`:
      - takes `GET_LOCK('xbit_vault_migrate', 30)` and fails if the lock isn't granted;
      - creates `schema_migrations` if missing;
      - applies each pending file in its own transaction, recording its version;
      - releases the lock in `finally`.
    - `assertSchemaCurrent(pool, dir)` throws a fixed error telling the operator to run `npm run db:migrate`.
    - `src/vault/migrate.ts` is the CLI entrypoint. It prints only the versions applied, and the `db:migrate` script calls it.
    - The pool factory `createPool(config)` sets the TLS options, `timezone: 'Z'` and the pool size.
    - `globalSetup` runs the migrations once.
  - Acceptance:
    - On an empty DB both tables are created and `schema_migrations` holds `1` and `2`. A second run applies nothing.
    - Two concurrent `applyMigrations` calls apply each migration exactly once.
    - With `0002` not applied, `assertSchemaCurrent` throws the "run db:migrate" message.
    - `migrations/` is included in the published package: add it to `files` in `package.json`.
  - Verify: `npm run test:integration -- tests/integration/migrations.test.ts`; `npm run build`
  - Files: `migrations/0001_vault_entries.sql`, `migrations/0002_vault_audit_events.sql`, `src/vault/migrations.ts`, `src/vault/migrate.ts`, `tests/integration/migrations.test.ts` (plus `package.json` scripts and files)
  - Depends on: 1, 3
  - Done 2026-11-24.
    - Spec changes: MySQL DDL isn't transactional, so it's one DDL statement per file, recorded only after it succeeds. The lock is per database (`xbit_vault_migrate:<db>`). `db:migrate` reads only `VAULT_DB_*` through the new `loadVaultDbConfig`. Documented the privileges needed for migrating and at runtime.
    - New `VaultSchemaError`.
    - `src/vault/mysql-connect.ts` builds every mysql2 connection: verified TLS 1.2+, UTC. The app pool never allows multiple statements; only the migration connection does.
    - `listMigrations` rejects gaps, duplicates, badly named files and empty files.
    - `assertSchemaCurrent` also detects a database newer than the build.
    - global-setup migrates the shared test DB as the restricted `vault` user. The migration tests use throwaway databases created as root.
    - The CLI is tested end to end: a fresh DB, re-running as a no-op, no master keys needed, a wrong password giving `db:migrate failed (ER_ACCESS_DENIED_ERROR)` with exit 1, missing env, and no secrets in the output.
    - Mutation checks: each of these is caught: no lock, recording the version before running the SQL, the CLI printing the raw driver error.

- [x] **Task 8: `MysqlVaultStore` passes the contract suite** (M)
  - Description:
    - Implement `createMysqlVaultStore(config)` in `src/vault/mysql-store.ts`. It calls `assertSchemaCurrent`, then implements every `VaultStore` method using parameterized queries only, with one transaction per changing method and the audit insert inside it.
    - `upsert` follows the plan: `SELECT … FOR UPDATE`, expire if inactive, then insert or update, with a bounded retry on `ER_LOCK_DEADLOCK`/`ER_DUP_ENTRY`.
    - Add `tests/integration/vault.mysql.test.ts`, which runs `runVaultContract` and truncates both tables before each test.
  - Acceptance:
    - `runVaultContract` passes against MySQL with no MySQL-specific skips.
    - A timestamp with millisecond precision round-trips exactly.
    - Closing the vault ends the pool, so the Vitest process exits without hanging handles.
  - Verify: `npm run test:integration`; `npm test`
  - Files: `src/vault/mysql-store.ts`, `tests/integration/vault.mysql.test.ts`, `tests/integration/db.ts` (truncate and pool helpers)
  - Depends on: 6, 7
  - Done 2026-11-24.
    - Differs from the plan: only the methods the contract tests are implemented. `purgeInactive`, `listNotEncryptedWith` and `reencrypt` throw "implemented in Task 10", as in the memory store, so no SQL lands without a test.
    - `upsert`, `replaceToken` and `expireIfInactive` lock the user's row with `SELECT … FOR UPDATE`. Every changing method runs in one transaction with its audit insert. The whole transaction is retried, up to 5 attempts with jittered backoff, on `ER_LOCK_DEADLOCK`/`ER_DUP_ENTRY`.
    - `createMysqlVaultStore` checks the schema version and closes its pool if the check fails. `index.ts` now exports `createMysqlVaultStore`, `loadVaultConfig`, `loadVaultDbConfig` and `VaultSchemaError`.
    - Gap found and fixed: a mutation making `delete` audit a no-op survived, because `vault.revoke` looks the entry up first, so the store's no-op paths only run in races. Added store-level no-op tests to the shared contract (`delete` of a missing entry, `expireIfInactive` on an active entry or unknown id, `replaceToken` on an inactive entry). Both stores pass them.
    - Mutation checks: each of these is caught: update path replacing the token hash, `touch` ignoring the 5-minute condition, a no-op `delete` auditing, an expired entry not deleted before re-insert, `expireIfInactive` skipping its re-check, and the driver timezone left at local (run under `TZ=America/New_York`).
    - The contract's teardown now tolerates a failed setup, so it doesn't hide the setup error.

- [x] **Task 9: Concurrency, rollback, plaintext scan and inactivity on MySQL** (S)
  - Description: Add MySQL-only integration tests for the guarantees the fake can't prove.
  - Acceptance:
    - A7: 20 parallel `upsertKey` calls for the same new user produce 1 row, exactly one `created` result, one `created` audit event and 19 `key_replaced` events, and the returned token resolves.
    - Rollback: a store wrapper whose audit insert fails (forced with a test-only SQL error hook) leaves both tables unchanged after `upsertKey` and `revoke`.
    - Plaintext scan: after A1–A4 with canary key and token values, `SELECT *` from both tables, cast to hex and text, contains neither canary.
    - A key replacement racing the expiry of an inactive entry ends with exactly one `expired` event, the old token dead, and the new entry intact. (Changed from "no `expired` event", which contradicted the Task 6 rule that an inactive entry counts as absent.)
  - Verify: `npm run test:integration`
  - Files: `tests/integration/vault.guarantees.test.ts`, `src/vault/mysql-store.ts` (only if a bug is found)
  - Depends on: 8
  - Done 2026-11-24.
    - A7 runs 5 rounds of 20 parallel upserts on a 25-connection pool.
    - Rollback is forced with MySQL triggers created as root, not a hook in production code. One trigger fails the audit insert; others fail the entry INSERT/UPDATE/DELETE.
    - The plaintext scan covers raw bytes, hex and base64 of every key and token in both tables.
    - The race runs 10 rounds.
    - Mutation checks:
      - Caught: no retry (4 of 5 A7 rounds fail); no `FOR UPDATE` (every race round fails); the audit written first, outside the transaction.
      - **Not caught:** the audit written last, outside the transaction. With the audit as the final statement, an audit failure still rolls back the change. The only exposure is a `COMMIT` failure after the audit insert, which can't be forced without hooks in production code. The guard is structural: `audit()` takes a `PoolConnection`, and passing the pool needs an explicit cast.

### Checkpoint C

- [x] The contract suite is green on both stores; Success Criteria 2, 3 and 5 met
- [x] `npm run typecheck && npm test && npm run test:integration && npm run build` green
- [x] Commit

---

## Phase 4: Operations and guarantees

- [x] **Task 10: `vault:purge-inactive` and `vault:rekey` commands** (M)
  - Description:
    - `src/vault/purge-inactive.ts`: load the config, call `store.purgeInactive` in batches of 500 until it returns 0, print `purged N inactive entries`, exit 0. On error, print a fixed message and exit 1.
    - `src/vault/rekey.ts`: repeatedly call `listNotEncryptedWith(activeId, 100)`. For each row, `open` with its key, `seal` with the active key and call `reencrypt`. Print the counts of re-encrypted and skipped rows.
    - Expose both as `vault:purge-inactive` and `vault:rekey` in `package.json`, and add a programmatic `purgeInactive()` / `rekey()` to `KeyVault`'s module exports so they can be tested without spawning processes.
  - Acceptance:
    - A12: a DB with 3 expired and 2 live entries goes to 2 live entries after a purge, the output is `purged 3 inactive entries` and there are 3 `expired` events. A second run purges 0.
    - A9: with ring `2:<new>,1:<old>`, rekey moves every row to `master_key_id = 2`. A vault built with ring `2:<new>` alone then resolves every token. A second run re-encrypts 0 rows.
    - Neither command prints a key, token, hash or DB URL. The test captures stdout and stderr and checks for the canary values.
  - Verify: `npm run test:integration -- tests/integration/commands.test.ts`; `npm run build && node --env-file=<test env> dist/vault/purge-inactive.js` against the compose DB
  - Files: `src/vault/purge-inactive.ts`, `src/vault/rekey.ts`, `src/vault/index.ts`, `tests/integration/commands.test.ts` (plus `package.json` scripts)
  - Depends on: 8
  - Done 2026-11-24.
    - Interface changes, both safety fixes:
      - `listNotEncryptedWith(masterKeyId, afterId, limit)` pages by id, so rows that can't be decrypted can't loop forever.
      - `reencrypt(id, from, to)` is a compare-and-swap on the old ciphertext's IV, so an app instance still on the old ring that replaces a user's key mid-rotation can't have that key overwritten.
    - Maintenance lives in `src/vault/maintenance.ts` (`purgeInactiveEntries`, `rekeyEntries`), not on `KeyVault`. Purge reads `loadVaultPurgeConfig` (DB settings and inactivity days only), never the master keys.
    - `rekeyEntries` returns `{ reencrypted, changedConcurrently, undecryptable }`. The CLI exits 1 if any row is undecryptable, telling the operator not to remove the old key. Rekey isn't activity: no audit event, and `key_updated_at` is unchanged.
    - The MySQL purge picks candidates with an unlocked scan, then expires each one through `expireIfInactive`, with its locked re-check.
    - Shared CLI error handling moved to `src/vault/cli.ts`; `migrate.ts` now uses it, with unchanged output.
    - Mutation checks: each of these is caught: MySQL or memory CAS ignoring the IV, purge SQL without `COALESCE` (never-used entries would never be purged), rekey touching `key_updated_at`, the rekey CLI exiting 0 with undecryptable rows, and the rekey cursor never advancing. That last one first hung the suite (an in-memory loop starves Vitest's timer), so every A9 rekey now runs through a bounded store wrapper that fails fast.

- [x] **Task 11: Leak guard, import boundary, coverage thresholds, README** (S)
  - Description:
    - `tests/vault/leak-guard.test.ts` triggers every error path (bad input, integrity failure, store failure whose driver error carries the canary in `message` and `sql`, and config errors) with canary values. It asserts that no canary appears in `message`, `stack` or `String(err)`, or in any console output captured during the test.
    - `tests/vault/boundary.test.ts` scans `src/**/*.ts` outside `src/vault/` for imports of `vault/` other than `vault/index.js`.
    - Add the `"src/vault/**": { lines: 90 }` threshold to `vitest.config.ts`, excluding `migrate.ts`, `rekey.ts` and `purge-inactive.ts`.
    - Add a README "Vault (multi-user mode)" section: the env vars, generating a master key, `db:migrate`, a daily `vault:purge-inactive` cron line, and master key rotation followed by `vault:rekey`.
  - Acceptance:
    - The leak-guard and boundary tests pass, and the boundary test fails if a temporary bad import is added. Check this manually, then remove the import.
    - `npm test -- --coverage` shows at least 90% of lines in `src/vault/**`.
    - The README section's commands match `package.json`.
  - Verify: `npm run typecheck && npm test -- --coverage && npm run test:integration -- --coverage && npm run build`
  - Files: `tests/vault/leak-guard.test.ts`, `tests/vault/boundary.test.ts`, `vitest.config.ts`, `README.md`
  - Depends on: 10
  - Done 2026-11-24.
    - Leak guard: 33 tests drive input, integrity, store-failure (canaries in the driver error's `message`, `sql` and `sqlMessage`, and a thrown string), maintenance, config and CLI paths. Console output is captured through `util.format`, i.e. what a terminal would show, including `cause`. `err.cause` itself is excluded by design: it keeps the raw driver error, so callers must log `err.message`, never the error object.
    - Mutation checks, all caught: `VaultUnavailableError` appending the cause's message, `runCli` printing the error object, the user-id input error echoing the value, config errors echoing the env value.
    - Boundary test: scans `src/` outside `src/vault/` for static, type, re-export, side-effect and dynamic imports. It also tests the checker itself on 11 bad and 5 good imports. A temporary `src/zz-boundary-probe.ts` importing `./vault/crypto.js` made it fail; removed.
    - Coverage is split across the two runs, because the MySQL files only run under integration: `npm test -- --coverage` enforces 90% on `src/vault/` except `mysql-store`, `mysql-connect` and `migrations` (at 99.2%), and `npm run test:integration -- --coverage` enforces 90% on those three (at 94.1%). The three CLI entrypoints are excluded. SPEC Testing Strategy and Success Criterion 1 updated to match.
    - SPEC: the Store layer bullet still described `INSERT … ON DUPLICATE KEY UPDATE`; corrected to the row-lock-and-retry design that was built. Migration privileges now include `SELECT`/`INSERT` on `schema_migrations`.

### Checkpoint: Complete

- [x] All 8 Success Criteria in `SPEC-key-vault.md` verified
- [x] `npm run typecheck && npm test -- --coverage && npm run test:integration -- --coverage && npm run build` green
- [x] Update `CAPABILITIES.md` to mark key-vault as done
- [x] Reviewed and approved 2026-11-24
- [x] Next: write the `http-transport` and `portal-api` specs (http-transport spec approved 2026-11-25; plan in `tasks/plan.md`)
