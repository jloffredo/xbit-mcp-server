# Spec: key-vault

Module `key-vault` of the multi-user initiative (see [`CAPABILITIES.md`](CAPABILITIES.md)). Status: **draft v2, awaiting approval** (2026-11-24). The open questions from the first draft are now resolved.

## Assumptions

1. **The vault trusts the caller about identity.** It never calls DCM. `portal-api` checks a submitted key with `GET /api/v1/me` and passes the returned `UserResponse.id` (an integer) to the vault as `dcmUserId`. Calls that act on an existing entry (replace key, reissue, revoke) are authorized by `portal-api` the same way: the caller proves they own a DCM key for that user id.
2. **One entry per DCM user, holding one token.** One deployment talks to one DCM instance, so `dcmUserId` alone identifies a user. A database shared by several DCM instances is not supported.
3. **Tokens are random, not derived from anything.** They are 32 bytes from `crypto.randomBytes`, so a plain SHA-256 is enough to store them safely. No slow hash and no pepper are needed.
4. **The master key comes from env**, as a base64 value of 32 bytes. A KMS is out of scope for this module.
5. **Plaintext DCM keys live only in JS memory, for the length of one call.** JS strings can't be wiped, so the spec doesn't promise to wipe them. It promises that a plaintext key is never written to the database, logs, errors or any cache inside the vault.
6. **Node ≥ 22.12, MySQL 8.0+ with InnoDB**, and a utf8mb4 database created by an operator. The migration runner creates tables, not the database.

## Objective

Give the rest of the system one small, hard-to-misuse API for:

- storing a DCM user's API key, encrypted at rest;
- issuing the secret token that forms that user's MCP URL, and returning it **only** when it is created;
- turning a token back into `{ dcmUserId, apiKey }` on every MCP request;
- replacing the key without changing the URL, issuing a new URL, and revoking everything.

**Consumers:** `http-transport` uses `resolve` and `ping`. `portal-api` uses `upsertKey`, `reissueToken`, `revoke` and `status`. Operators use the migration and rekey commands.

### Acceptance

- A1. `upsertKey` for a new `dcmUserId` stores the encrypted key and returns `{ status: "created", token }`.
- A2. `upsertKey` for an existing `dcmUserId` replaces the encrypted key, keeps the token, and returns `{ status: "updated" }` with **no** token. The user's existing URL keeps working and now uses the new key.
- A3. `reissueToken` issues a new token for an existing entry, and the old token stops resolving immediately. It returns `null` if there is no entry.
- A4. `revoke` hard-deletes the entry, including the ciphertext. After that, the token resolves to `null`. It returns whether an entry existed.
- A5. `resolve(token)` returns `{ dcmUserId, apiKey }` for a live token. It returns `null` for an unknown, revoked or badly formatted token, without querying the DB in the badly formatted case.
- A6. `status(dcmUserId)` returns timestamps only (`createdAt`, `keyUpdatedAt`, `tokenIssuedAt`, `lastUsedAt`, `expiresAt`), never the key, token or token hash. For an entry that is already inactive it returns `null`.
- A7. Two concurrent `upsertKey` calls for the same new user end with exactly one entry. Exactly one call gets `created` and a token, and that token resolves.
- A8. Swapping ciphertext between two rows, or changing any byte of it, makes `resolve` throw `VaultIntegrityError` instead of returning the wrong user's key.
- A9. After the master key is rotated and `vault:rekey` has run, every entry decrypts with the new key and the old key can be removed from env.
- A10. Every change writes one audit event **in the same transaction** as the change itself: `created`, `key_replaced`, `token_reissued`, `revoked` or `expired`. A call that changes nothing writes no event (for example `revoke` or `reissueToken` with no entry). Audit rows contain only `dcmUserId`, the event and a timestamp.
- A11. An entry with no activity for `VAULT_INACTIVITY_DAYS` days (default **180**) is treated as revoked: `resolve` returns `null`, deletes the entry and writes an `expired` event. Activity means the latest of `last_used_at`, `key_updated_at` and `token_issued_at`. So using the URL, replacing the key or reissuing the token each restarts the clock. Every operation treats an inactive entry that hasn't been purged yet as absent. `upsertKey` expires it (writing an `expired` event) and then creates a fresh entry with a **new** token, so the old URL never comes back. `reissueToken` returns `null`, `status` returns `null`, and `revoke` expires the entry (writing `expired`, not `revoked`) and returns `false`.
- A13. `ping()` resolves when storage answers and throws `VaultUnavailableError` when it doesn't. It reads and writes no entry and writes no audit event. MySQL runs `SELECT 1`. _(Added 2026-11-25 for `SPEC-http-transport.md` H15.)_
- A12. `npm run vault:purge-inactive` deletes every inactive entry, writes one `expired` event for each and prints only the count. It can be re-run safely, so it works as a daily cron job. The check in `resolve` (A11) makes sure a stale URL stops working even if the job never runs.

## Public API

```ts
// src/vault/index.ts
export interface KeyVault {
  upsertKey(
    dcmUserId: number,
    apiKey: string,
  ): Promise<{ status: "created"; token: string } | { status: "updated" }>;
  reissueToken(dcmUserId: number): Promise<string | null>;
  revoke(dcmUserId: number): Promise<boolean>;
  resolve(token: string): Promise<{ dcmUserId: number; apiKey: string } | null>;
  status(dcmUserId: number): Promise<VaultEntryStatus | null>;
  ping(): Promise<void>; // added 2026-11-25 for http-transport's /readyz
  close(): Promise<void>;
}

export interface VaultEntryStatus {
  createdAt: Date;
  keyUpdatedAt: Date;
  tokenIssuedAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date; // last activity + VAULT_INACTIVITY_DAYS
}

export function createKeyVault(deps: {
  store: VaultStore; // MySQL in production, in-memory fake in tests
  masterKeys: MasterKeyRing; // parsed from env by loadVaultConfig()
  inactivityDays: number; // from VAULT_INACTIVITY_DAYS
  now?: () => Date;
}): KeyVault;
```

**Input rules (checked with zod, rejected with `VaultInputError`):**

- `dcmUserId` must be a positive integer up to 2³²−1.
- `apiKey` must be 1–1024 characters and at most 2048 bytes as UTF-8, so its ciphertext fits `VARBINARY(2048)` (GCM ciphertext is the same length as the plaintext). It is stored exactly as given, with no trimming.
- In `resolve`, a token that fails the format check returns `null` rather than throwing, so the HTTP layer can't tell a malformed token from an unknown one.

**Errors:** `VaultInputError`, `VaultIntegrityError` (a ciphertext fails to authenticate, or a key id isn't in the ring) and `VaultUnavailableError` (DB connection or query failure, with the driver error kept only as `cause`). Every message is a fixed string. None of them ever contains a token, token hash, API key, ciphertext, DB URL or SQL parameter.

## Design

### Token

- Format: `xbv1_` + base64url (no padding) of 32 random bytes, which is 48 characters in total. The prefix lets secret scanners and log redactors recognize it, and the `v1` leaves room for a future format.
- Format check: `/^xbv1_[A-Za-z0-9_-]{43}$/`.
- Stored as `SHA-256(token)`, 32 raw bytes, under a unique index. A lookup finds the row by that hash. The plaintext token is never stored.

### Key encryption

- AES-256-GCM through `node:crypto`. Each encryption gets a fresh random 12-byte IV and a 16-byte tag.
- **AAD** is `"xbit-key-vault:v1:" + dcmUserId`. This binds each ciphertext to its own row, which is what gives A8.
- **The master key ring** comes from `VAULT_MASTER_KEYS="<id>:<base64>,<id>:<base64>"`. The first entry is the active key and encrypts all new data. The others are used for decryption only. Every row records the `master_key_id` that encrypted it.
- **`vault:rekey`** re-encrypts every row whose `master_key_id` isn't the active one, one row at a time, and prints counts only. It can be re-run safely.
  - Each write is a compare-and-swap on the row's exact old ciphertext (its IV is unique per encryption). If the user's key changed meanwhile, for example sealed by an app instance still running the old ring, the row is left alone and counted as "changed concurrently". Rekey never overwrites a newer key with an older one.
  - Rows are paged by id, so a row that can't be decrypted (an unknown key id or tampering) is counted once, and the run still finishes. If any row can't be decrypted, the command exits 1 and says not to remove the old key.
  - Re-encryption isn't user activity: `key_updated_at` and therefore expiry are unchanged, and it writes no audit event.
- **Maintenance needs the least secrets.** `vault:purge-inactive` reads only `VAULT_DB_*` and `VAULT_INACTIVITY_DAYS`, never the master keys. `vault:rekey` reads `VAULT_DB_*` and `VAULT_MASTER_KEYS`. Both live in `src/vault/maintenance.ts` (`purgeInactiveEntries`, `rekeyEntries`), separate from the `KeyVault` API that the portal and transport use.

### Schema (migration `0001_vault_entries.sql`)

```sql
CREATE TABLE vault_entries (
  id              BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT PRIMARY KEY,
  dcm_user_id     INT UNSIGNED     NOT NULL,
  token_hash      BINARY(32)       NOT NULL,
  key_ciphertext  VARBINARY(2048)  NOT NULL,
  key_iv          BINARY(12)       NOT NULL,
  key_tag         BINARY(16)       NOT NULL,
  master_key_id   SMALLINT UNSIGNED NOT NULL,
  created_at      DATETIME(3)      NOT NULL,
  key_updated_at  DATETIME(3)      NOT NULL,
  token_issued_at DATETIME(3)      NOT NULL,
  last_used_at    DATETIME(3)      NULL,
  UNIQUE KEY uq_vault_dcm_user (dcm_user_id),
  UNIQUE KEY uq_vault_token_hash (token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### Audit schema (migration `0002_vault_audit_events.sql`)

```sql
CREATE TABLE vault_audit_events (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  dcm_user_id INT UNSIGNED    NOT NULL,
  event       ENUM('created','key_replaced','token_reissued','revoked','expired') NOT NULL,
  occurred_at DATETIME(3)     NOT NULL,
  KEY ix_vault_audit_user (dcm_user_id, occurred_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

- There is no foreign key to `vault_entries`, because the audit trail has to outlive deleted entries.
- The vault only ever inserts rows here. It never updates or deletes them, and keeps them indefinitely.
- Request details such as IP address or user agent are not recorded in this module. If `portal-api` wants them, that is a schema change and an ask-first item.

All timestamps are UTC, set by the app (`now()`) so tests can control them.

### Inactivity expiry

- `lastActivity = GREATEST(COALESCE(last_used_at, token_issued_at), key_updated_at, token_issued_at)`, and an entry is inactive once `lastActivity < now − inactivityDays`.
- `resolve` and `status` check this after finding the row. When `resolve` finds an inactive row it deletes it, as long as the row is still inactive at that moment (so a concurrent key replacement wins). It writes `expired` in the same transaction and returns `null`.
- `vault:purge-inactive` runs the same delete for all inactive rows in batches of 500.
- Because `last_used_at` is updated at most every 5 minutes, the clock can lag by up to 5 minutes. That doesn't matter at a 180-day scale.

### Store layer

`VaultStore` is a narrow interface that holds bytes, not secrets: rows with ciphertext and hashes. `createKeyVault` does all the crypto and token handling on top of it.

- `MysqlVaultStore` (`mysql2/promise` pool) is the only production implementation. Every query is parameterized.
- Every change runs in one transaction with its audit insert, and locks the user's row first (`SELECT … FOR UPDATE`). Two concurrent first registrations race on the `dcm_user_id` unique index: the loser gets `ER_DUP_ENTRY`, and the whole transaction is retried (as it is on `ER_LOCK_DEADLOCK`), up to 5 attempts with jittered backoff. The retry finds the winner's row and updates its key (A7).
- `resolve` updates `last_used_at` only when the stored value is NULL or more than 5 minutes old. That keeps each MCP request to at most one extra write per user per 5 minutes.
- The vault itself caches nothing. Whether `http-transport` caches resolved entries in memory is decided in that module's spec.

### Migrations

- SQL files go in `migrations/NNNN_name.sql`. A `schema_migrations(version, applied_at)` table records which have run.
- `npm run db:migrate` takes `GET_LOCK('xbit_vault_migrate:<database>', 30)` so several instances can't migrate the same database at once. It then applies the pending files in order. A version is recorded in `schema_migrations` only after its file has fully succeeded.
- **MySQL DDL is not transactional**: every `CREATE`/`ALTER` commits immediately. So each migration file holds **one** DDL statement, and a failure can never leave a half-applied file behind. The runner's own connection is the only one opened with `multipleStatements`; the app pool never has it.
- `db:migrate` reads only the `VAULT_DB_*` variables (through `loadVaultDbConfig`). It never needs the master keys.
- The DB user that runs `db:migrate` needs `CREATE`, `ALTER` and `INDEX` on the vault database, plus `SELECT` and `INSERT` for `schema_migrations`. The app at runtime needs only `SELECT`, `INSERT`, `UPDATE` and `DELETE`.
- Migrations are forward-only. No down migrations.
- On startup, `createMysqlVaultStore` checks that the newest applied version matches the newest file. If not, it fails with a fixed-string error telling the operator to run `db:migrate`. The server never migrates on its own.

## Tech Stack

The v1 stack (TypeScript, zod 4, Vitest 5, Node ≥ 22.12) plus **`mysql2`**, which is approved in `CAPABILITIES.md`. No other new runtime dependencies. Integration tests use Docker Compose with the official `mysql:8.4` image, so testcontainers isn't needed.

## Configuration

Parsed by `loadVaultConfig(env)` in `src/vault/config.ts`, in the same style as `src/config.ts`: zod, fixed-string messages, and no env value ever echoed back.

| Variable                | Required | Description                                                                                                                         |
| ----------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `VAULT_DB_URL`          | yes      | `mysql://user:pass@host:3306/dbname`                                                                                                |
| `VAULT_DB_TLS`          | no       | `required` (default) or `off`. Production keeps `required` even on the private network. `off` is meant for local Docker tests only. |
| `VAULT_DB_TLS_CA`       | no       | Path to a PEM CA bundle, for a MySQL server that uses a private CA. The server certificate is always verified when TLS is on.       |
| `VAULT_INACTIVITY_DAYS` | no       | Days without activity before an entry expires (default `180`, allowed range 1–3650)                                                 |
| `VAULT_DB_POOL_SIZE`    | no       | Pool connection limit (default `10`)                                                                                                |
| `VAULT_MASTER_KEYS`     | yes      | `id:base64key[,id:base64key…]`. The ids are unique integers 1–65535, and each key decodes to exactly 32 bytes.                      |

Generate a master key with `openssl rand -base64 32`. These variables go in the same `chmod 600` env file as the DCM settings, never in the repo.

## Commands

```
Migrate:      npm run db:migrate            # node --env-file=… dist/vault/migrate.js
Rekey:        npm run vault:rekey           # node --env-file=… dist/vault/rekey.js
Purge:        npm run vault:purge-inactive  # node --env-file=… dist/vault/purge-inactive.js (daily cron)
Unit tests:   npm test                      # unchanged; vault unit + in-memory contract tests, no Docker
Integration:  npm run test:integration      # vitest run --config vitest.integration.config.ts (globalSetup generates test certs, runs compose up --wait, finds the port, and runs compose down -v at the end)
DB down:      docker compose -f compose.test.yaml down -v
Typecheck:    npm run typecheck
```

## Project Structure

```
src/vault/
  index.ts           → createKeyVault, KeyVault, error classes (the only import other modules use)
  config.ts          → loadVaultConfig: env → { db, masterKeys }
  crypto.ts          → MasterKeyRing parsing, seal/open with AES-256-GCM + AAD
  token.ts           → generateToken, hashToken, isWellFormedToken
  store.ts           → VaultStore interface and row types
  mysql-store.ts     → createMysqlVaultStore (pool, queries, schema version check)
  migrate.ts         → db:migrate entrypoint
  rekey.ts           → vault:rekey entrypoint
  purge-inactive.ts  → vault:purge-inactive entrypoint
migrations/
  0001_vault_entries.sql
  0002_vault_audit_events.sql
tests/vault/
  crypto.test.ts           → unit
  token.test.ts            → unit
  config.test.ts           → unit
  memory-store.ts          → in-memory VaultStore fake (test-only, not shipped)
  vault-contract.ts        → shared behavior suite: A1–A12 against any VaultStore
  vault.memory.test.ts     → runs the contract against the fake
tests/integration/
  vault.mysql.test.ts      → runs the contract against real MySQL, plus migration and concurrency tests
compose.test.yaml          → mysql:8.4 on a random port, tmpfs storage
vitest.integration.config.ts
```

## Code Style

The same conventions as `SPEC.md`: Prettier defaults, kebab-case files, no `any`, dependencies injected rather than held in module-level singletons. Secrets go through the vault as values, never as part of messages:

```ts
// src/vault/index.ts (excerpt)
async resolve(token) {
  if (!isWellFormedToken(token)) return null;
  const row = await guard(() => store.findByTokenHash(hashToken(token)));
  if (!row) return null;
  const apiKey = open(masterKeys, row, aadFor(row.dcmUserId)); // throws VaultIntegrityError
  await guard(() => store.touch(row.id, now()));
  return { dcmUserId: row.dcmUserId, apiKey };
}

// guard() maps any driver error to new VaultUnavailableError({ cause }) with a fixed message.
```

## Testing Strategy

- **Unit (`npm test`, no Docker):**
  - `crypto`: a round trip works. Flipping one bit of the ciphertext, IV or tag throws. Decrypting with a different user id's AAD throws. An unknown key id throws. Two encryptions of the same plaintext produce different IVs and ciphertexts. Bad key-ring strings are rejected (wrong length, duplicate id, empty).
  - `token`: the format check passes generated tokens. The hash is 32 bytes and deterministic. 10,000 generated tokens contain no duplicates. Badly formatted tokens are rejected.
  - `config`: required, default and invalid cases. No env value appears in error text.
- **Contract (`vault-contract.ts`):** one suite covering A1–A12, run against both the in-memory fake (`npm test`) and MySQL (`npm run test:integration`), so the two implementations can't drift apart.
- **Integration only:**
  - Migrations are applied once and are idempotent when re-run.
  - Two concurrent `db:migrate` runs don't both apply a migration.
  - The startup version check fails when a migration is pending.
  - A7 passes with 20 parallel upserts.
  - After a full A1–A4 cycle, no row or column in `vault_entries` or `vault_audit_events` holds the plaintext key or the plaintext token. The test dumps both tables and searches them for the plaintext.
  - If the change fails partway through a transaction, nothing is left behind (A10). Test-only MySQL triggers force the failure inside the store's real transaction, so production code has no test hooks. One trigger rejects the audit insert, and the test checks the entry change rolled back. Another rejects the entry change, and the test checks no audit row remains.
  - The inactivity boundary works with an injected `now()`: at exactly 180 days minus 1 ms the entry resolves, and at 180 days plus 1 ms it is expired. A key replacement racing the expiry of an inactive entry ends with exactly one `expired` event, the old token dead, and one live entry with a new token and the new key.
  - TLS: with `VAULT_DB_TLS=required`, connecting to a server that doesn't offer TLS fails with a fixed message. Compose runs MySQL with a generated self-signed certificate, and `VAULT_DB_TLS_CA` points to it, so the happy path also runs over TLS.
- **Leak guard:** a test triggers every error path with a known canary key and token. It asserts that the canary appears in no `message`, `stack` or `String(err)`, and in nothing the vault writes to console.
- **Coverage:** at least 90% of lines in `src/vault/**`, excluding the `migrate.ts`, `rekey.ts` and `purge-inactive.ts` entrypoints, which integration tests run as child processes. The files that need MySQL (`mysql-store.ts`, `mysql-connect.ts`, `migrations.ts`) are measured by `npm run test:integration -- --coverage` (threshold in `vitest.integration.config.ts`); the rest by `npm test -- --coverage` (threshold in `vitest.config.ts`).

## Boundaries

- **Always:**
  - Use parameterized SQL.
  - Use a fresh IV for every encryption, with AAD binding each ciphertext to its user.
  - Use fixed-string error messages.
  - Run `npm run typecheck && npm test` before calling a task done, and also `npm run test:integration` for any task that touches `mysql-store.ts` or `migrations/`.
- **Ask first:**
  - Any schema change or new migration not listed here.
  - Any dependency beyond `mysql2`.
  - Changing the cipher, the token format or the AAD format.
  - Adding caching of plaintext keys.
  - Soft-delete or audit-log tables.
- **Never:**
  - Store or log a plaintext API key or token.
  - Log token hashes, ciphertext, `VAULT_DB_URL` or the master keys.
  - Return a token from anything other than the `created` case of `upsertKey` or from `reissueToken`.
  - Build SQL by string concatenation.
  - Run migrations automatically at server start.
  - Commit `.env` files or real master keys. Test keys are generated per run.

## Success Criteria

1. `npm run typecheck`, `npm test -- --coverage` and `npm run test:integration -- --coverage` pass, with vault coverage of at least 90% of lines in each run's files.
2. The contract suite (A1–A12) passes against both the in-memory store and MySQL 8.4.
3. The plaintext-scan integration test finds no plaintext key or token anywhere in `vault_entries`.
4. The leak-guard test passes: the canary key and token appear in no error or log output.
5. `npm run db:migrate` on an empty database creates the schema. A second run is a no-op. Starting with a pending migration fails with the "run db:migrate" message.
6. With `VAULT_MASTER_KEYS="2:<new>,1:<old>"`, `npm run vault:rekey` moves every row to key 2, after which the vault works with `VAULT_MASTER_KEYS="2:<new>"` alone.
7. No other module imports anything from `src/vault/` except through `src/vault/index.ts`. A test or lint rule enforces this.
8. Running `npm run vault:purge-inactive` against a DB that holds both expired and live entries deletes only the expired ones, prints the count and writes one `expired` event for each.

## Resolved Questions

1. **Audit trail:** yes. Migration `0002` adds `vault_audit_events`, an insert-only table kept indefinitely that holds no secrets (A10).
2. **Unused entries:** expire after 180 days without activity, configurable with `VAULT_INACTIVITY_DAYS`. Expiry is enforced when a token is looked up and also by a daily purge command (A11, A12).
3. **Lost URL:** accepted. A lost URL can only be replaced through `reissueToken`, which revokes the old one. Tokens are never stored in a recoverable form.
4. **DB TLS:** MySQL will run on a private network, but TLS stays on by default (`required`, with the certificate verified, and an optional private CA). `off` is used only for local tests.

## Open Questions

None.

## Amendment 1: stale pooled connections (A13–A15)

Status: **approved 2026-11-27** (the user approved the fix on 2026-11-27, when `exposure` E1 found the problem). Plan: `exposure` task K1 in [`tasks/todo.md`](tasks/todo.md). The demo's TiDB Cloud Starter endpoint silently drops connections that sit idle for 340 s, and cuts any connection after 30 min. `mysql2` 3.24.6 runs its idle cleanup only when `maxIdle < connectionLimit`, and our pool sets neither, so idle connections are kept forever. On Cloud Run, the process gets no CPU between requests, so a timer can't clean the pool either. MySQL's own `wait_timeout` (8 h by default) causes the same failure, just more rarely. A1–A12 don't change.

- **A13. No stale connection is used.**
  - **How the store takes connections:** it takes every connection itself with `getConnection` and remembers when each one was first seen and when it was last released.
  - **When one is stale:** a connection idle longer than `VAULT_DB_MAX_IDLE_SECONDS` (default `240`), or first seen longer than `VAULT_DB_MAX_LIFETIME_SECONDS` ago (default `1500`), is destroyed instead of used, and another is taken.
  - **No timers:** the check runs when a connection is taken, so it holds even when the process is paused between requests.
- **A14. One retry on a lost connection.** Some errors mean the connection itself is gone: `PROTOCOL_CONNECTION_LOST`, `ECONNRESET`, `EPIPE`, and `ER_CLIENT_INTERACTION_TIMEOUT` (MySQL 8.0.24+). When an operation fails with one of these, the connection is destroyed. If the operation is safe to repeat, it runs once more on a new connection.
  - **Safe to repeat:**
    - the reads: `findByTokenHash`, `findByUserId`, `listNotEncryptedWith`, the candidate query in `purgeInactive`, and `ping`;
    - `touch`;
    - a transaction whose failure came before `COMMIT` was sent.
  - **Not repeated:** a failure during `COMMIT`, whose outcome is unknown, and `reencrypt`, whose repeat would be misreported as a concurrent change. Both are thrown as before, so the caller gets `VaultUnavailableError`.
  - **Limits:** a second failure is thrown as it is. These retries are separate from the 5 attempts for deadlocks and duplicate keys.
- **A15. Configuration.**
  - **Ranges:** `VAULT_DB_MAX_IDLE_SECONDS` takes integers 1–86400, and `VAULT_DB_MAX_LIFETIME_SECONDS` takes 60–86400.
  - **Errors:** fixed strings, with no value echoed.
  - **Who reads them:** the server, `vault:purge-inactive` and `vault:rekey`. `db:migrate` uses a single short-lived connection and doesn't read them.

### Tests

- **Unit (`npm test`):** a fake pool whose connections fail on demand, with an injected clock. It checks:
  - stale connections are destroyed by idle time and by age;
  - an error before `COMMIT` is retried once;
  - a failure during `COMMIT` and a failing `reencrypt` aren't retried;
  - a second failure is thrown;
  - a non-connection error, such as a syntax error, isn't retried.
- **Config:** each new variable's default, its range edges, and an invalid value that isn't echoed.
- **Integration (Docker MySQL):**
  - A root connection runs `KILL <CONNECTION_ID()>` on the app's pooled connection. The next `resolve` and `upsertKey` succeed, on a new `CONNECTION_ID()`.
  - With `VAULT_DB_MAX_IDLE_SECONDS=1`, an operation after 1.1 s idle runs on a new connection.
  - The contract suite (A1–A12) is unchanged.
- **TiDB (exposure E2, opt-in, slow):** after 360 s idle, `resolve` succeeds.
- **Coverage:** stays at 90% of lines or more.

### Files

- `src/vault/mysql-store.ts`: connection handling, with an optional `now`.
- `src/vault/config.ts`: the two variables.
- `tests/vault/` (unit) and `tests/integration/vault.mysql.test.ts`.
- `README.md`: two rows in "Vault configuration".
