# Capability Map: Multi-user remote access

Lets each DCM user register their own API key in a web portal and get a personal MCP URL. An agent connected through that URL sees only what DCM allows for that user's key.

Approved 2026-11-24. Module ids are fixed for the length of this initiative. Each module has its own `SPEC-<id>.md` next to this file. `SPEC.md` remains the v1 (stdio, single-user) spec, and it still applies to the tool catalogue.

| Module id        | Responsibility                                                                                                                                                                                 | Depends on                    | Spec                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------- |
| `key-vault`      | MySQL schema and migrations; encrypt and decrypt keys; issue, look up, replace and revoke URL tokens; one record per DCM user                                                                  | —                             | [`SPEC-key-vault.md`](SPEC-key-vault.md) (done)                                       |
| `http-transport` | HTTP server; Streamable HTTP MCP endpoint at `/mcp/{token}`; a separate DCM client per request, built from that user's key; tokens kept out of logs; serves the built UI; stdio mode unchanged | `key-vault`                   | [`SPEC-http-transport.md`](SPEC-http-transport.md) (done)                             |
| `portal-api`     | `/api` endpoints to register, replace and revoke; `getMe` check of submitted keys; rate limiting; CSRF protection; request and response contract                                               | `key-vault`                   | [`SPEC-portal-api.md`](SPEC-portal-api.md) (done)                                     |
| `portal-ui`      | React + Vite SPA: key form, show the URL once with a copy button, replace and revoke screens                                                                                                   | `portal-api` (contract only)  | [`SPEC-portal-ui.md`](SPEC-portal-ui.md) (done, including Amendment 1: visual design) |
| `exposure`       | Where deployments are reachable from; the free public demo on Cloud Run + TiDB Cloud Starter (scripts, cost kill switch, log exclusion); the optional portal notice                            | `http-transport`, `portal-ui` | [`SPEC-exposure.md`](SPEC-exposure.md) (approved)                                     |

Build order: `key-vault` first, then `http-transport` and `portal-api` in parallel, then `portal-ui`, then `exposure` (added 2026-11-27).

## Decisions that apply across modules

- **Auth model:** a capability URL `https://<host>/mcp/<token>`. The token works as a bearer secret.
- **Key storage:** MySQL, with each DCM key encrypted under a server master key.
- **Key rotation:** a new key for the same DCM user replaces the stored key and leaves the URL unchanged.
- **Exposure:** _(decided 2026-11-27, SPEC-exposure X1)_ the demo is public, on Cloud Run, against the DCM sandbox only. Production is still undecided, so every module keeps its public-internet design; deploying production needs an amendment to `SPEC-exposure.md` that settles its exposure first.
- **Authorization:** DCM alone decides what each user can access. This server never widens or narrows a user's access, and it stays read-only (GET only).
- **One DCM instance per deployment:** `DCM_BASE_URL` is server config and can't be chosen by users.
- **Approved new dependencies:** `mysql2`, `express`, `react`, `react-dom`, `vite`, `@vitejs/plugin-react` (the React packages go in `portal-ui/`). `portal-ui/` dev dependencies: `typescript`, `vitest`, `@vitest/coverage-v8`, `@testing-library/react`, `@testing-library/user-event`, `jsdom`, `@types/react`, `@types/react-dom`. Migrations are plain SQL files run by our own small runner.
