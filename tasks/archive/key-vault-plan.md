# Implementation Plan: key-vault

Spec: [`SPEC-key-vault.md`](../../SPEC-key-vault.md) (approved 2026-11-24). Module map: [`CAPABILITIES.md`](../../CAPABILITIES.md). Task checklist: [`key-vault-todo.md`](key-vault-todo.md). The completed v1 plan and checklist are in [`tasks/archive/`](./).

## Overview

Build `src/vault/`: an encrypted, MySQL-backed store of DCM API keys. It hands out capability tokens, records an audit trail and expires entries after 180 days without use. Pure logic (crypto, tokens, config) and the vault's behavior are built and tested against an in-memory store first. The MySQL store has to pass the same contract suite. The riskiest piece, MySQL 8.4 over verified TLS in Docker, is proven in Task 1 before anything depends on it.

## Architecture Decisions

- **The store owns atomicity, and the vault owns secrets.** `VaultStore` methods are whole operations (for example `upsert(row, cutoff, at)`), and each one writes its audit event inside its own transaction. The vault does all encryption, token generation and hashing, so a store never sees plaintext. That keeps A10 (atomic audit) a store guarantee instead of something every caller has to get right.
- **The store interface is final from Task 4 onward.** All methods are declared up front, including expiry, purge and rekey, so the in-memory fake and the MySQL store implement one contract and the shared suite never has to be restructured.

  ```ts
  interface VaultStore {
    findByTokenHash(hash: Buffer): Promise<VaultRow | null>;
    findByUserId(dcmUserId: number): Promise<VaultRow | null>;
    upsert(
      row: NewVaultRow,
      inactiveBefore: Date,
      at: Date,
    ): Promise<"created" | "updated">;
    replaceToken(
      dcmUserId: number,
      tokenHash: Buffer,
      inactiveBefore: Date,
      at: Date,
    ): Promise<boolean>;
    delete(dcmUserId: number, at: Date): Promise<boolean>; // writes 'revoked'
    expireIfInactive(
      id: number,
      inactiveBefore: Date,
      at: Date,
    ): Promise<boolean>; // writes 'expired'
    purgeInactive(
      inactiveBefore: Date,
      at: Date,
      limit: number,
    ): Promise<number>;
    touch(id: number, at: Date, ifOlderThan: Date): Promise<void>;
    listNotEncryptedWith(
      masterKeyId: number,
      afterId: number, // Task 10: page by id so undecryptable rows can't loop
      limit: number,
    ): Promise<VaultRow[]>;
    reencrypt(
      id: number,
      from: SealedKey, // Task 10: compare-and-swap on the exact old ciphertext
      to: SealedKey,
    ): Promise<boolean>;
    close(): Promise<void>;
  }
  ```

- **`upsert` behavior:** inside one transaction, `SELECT … FOR UPDATE` by `dcm_user_id`. If the row is inactive, delete it and write `expired`. Then insert (writing `created` with the new token hash) or update the key columns only (writing `key_replaced`). If MySQL reports a deadlock (`ER_LOCK_DEADLOCK`) or a duplicate key (`ER_DUP_ENTRY`) from a concurrent first insert, retry up to 3 times. This covers A7 and the "inactive counts as absent" rule.
- **Time is always passed in.** Stores never call `NOW()`. The vault computes `inactiveBefore = now − inactivityDays` and passes timestamps down, so tests control all time-based behavior on both stores.
- **The integration harness lives in Vitest `globalSetup`:** generate a throwaway CA and server certificate (with SAN `localhost`/`127.0.0.1`) using `openssl` into the gitignored `tests/integration/.certs/`, run `docker compose up --wait`, find the random host port with `docker compose port`, export the env vars, and run `compose down -v` in teardown. A second compose service runs MySQL with TLS disabled, for the "TLS required fails" test.
- **The test DB is reset between test files** by truncating both tables (the schema is migrated once in globalSetup), so test files stay independent.
- **The import boundary is enforced by a test** (Success Criterion 7). It scans `src/**/*.ts` outside `src/vault/` for imports of `vault/` paths other than `vault/index.js`, which avoids adding ESLint.

## Dependency Graph

```
T1 integration harness (mysql2, compose, TLS) ──────────────┐
T2 crypto ─┐                                               │
T3 token + config ─┤                                        │
           └─> T4 store interface + fake + upsert/resolve ──┤
                    └─> T5 reissue/revoke/status            │
                         └─> T6 inactivity expiry           │
                                   ├────────────────────────┴─> T7 migrations + db:migrate
                                   │                              └─> T8 MysqlVaultStore core (contract)
                                   │                                   └─> T9 concurrency, rollback, plaintext scan
                                   └──────────────────────────────────> T10 purge-inactive + rekey commands
                                                                          └─> T11 leak guard, import boundary, coverage, README
```

T1 doesn't depend on T2–T6, so the two can run in parallel. T7 needs both chains.

## Task List

### Phase 1: Risk first and pure logic

- [x] Task 1: Integration harness: MySQL 8.4 over verified TLS in Docker
- [x] Task 2: `crypto.ts`: master key ring, seal/open with AES-256-GCM and AAD
- [x] Task 3: `token.ts` and `config.ts`

### Checkpoint A

- [x] `npm run typecheck && npm test` green; `npm run test:integration` connects over TLS and shows that TLS-required fails against the non-TLS server

### Phase 2: Vault behavior against the in-memory store

- [x] Task 4: `VaultStore` interface, in-memory fake, `createKeyVault` with `upsertKey` and `resolve`, contract suite (A1, A2, A5, A8, A10 partial)
- [x] Task 5: `reissueToken`, `revoke`, `status` (A3, A4, A6, A10 complete)
- [x] Task 6: inactivity expiry in every operation (A11, `expiresAt`)

### Checkpoint B

- [x] The full contract suite passes against the fake; vault behavior is complete; review the API with the human before writing SQL

### Phase 3: MySQL

- [x] Task 7: Migration runner, `0001` and `0002`, `db:migrate`, schema version check
- [x] Task 8: `MysqlVaultStore` passes the contract suite
- [x] Task 9: Concurrency (A7), transaction rollback (A10), plaintext scan, inactivity boundary on MySQL

### Checkpoint C

- [x] The contract suite is green on both stores; Success Criteria 2, 3 and 5 met

### Phase 4: Operations and guarantees

- [x] Task 10: `vault:purge-inactive` (A12) and `vault:rekey` (A9) commands
- [x] Task 11: Leak guard, import-boundary test, coverage thresholds, README "Vault" section

### Checkpoint: Complete

- [x] All 8 Success Criteria in `SPEC-key-vault.md` met; ready for review and for the `http-transport` and `portal-api` specs

## Risks and Mitigations

| Risk                                                                                                      | Impact | Mitigation                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MySQL 8.4 TLS setup (custom certs, disabling TLS for the negative test) behaves differently from expected | High   | Proved first, in Task 1. If disabling TLS in 8.4 is awkward, fall back to a tiny TCP stub that answers the MySQL handshake without the SSL capability flag, which `mysql2` refuses when `ssl` is set.            |
| InnoDB gap-lock deadlocks under concurrent upserts for a new user                                         | Med    | Bounded retry on `ER_LOCK_DEADLOCK`/`ER_DUP_ENTRY`; Task 9 runs 20 parallel upserts                                                                                                                              |
| The in-memory fake drifts from MySQL semantics (transactions, timestamp precision)                        | Med    | One shared contract suite for both; the fake stores `DATETIME(3)`-precision dates (millisecond truncation) to match MySQL                                                                                        |
| `mysql2` errors carry SQL text and parameters (hashes, ciphertext) in `message` and `sql`                 | High   | `guard()` wraps every store call: a fixed message, the driver error only as `cause`. The Task 11 leak guard also checks that the canary values don't appear in `cause.message`, and the vault never logs `cause` |
| Docker isn't available in some environment (for example CI later)                                         | Low    | `npm test` needs no Docker; integration tests are a separate command                                                                                                                                             |
| The `DATETIME` timezone is misread if the session time zone isn't UTC                                     | Med    | The pool sets `timezone: 'Z'` and `dateStrings: false`; Task 9 asserts that a known timestamp round-trips exactly                                                                                                |

## Parallelization

- T1 and T2–T6 are independent.
- T10 can start once T8 is done, in parallel with T9.
- Everything else is sequential.

## Open Questions

None. The only spec gaps found during planning were the "inactive entry counts as absent" rule and the details of the integration command, and both have been written into `SPEC-key-vault.md`.
