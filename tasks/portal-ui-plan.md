# Implementation Plan: portal-ui

Spec: [`SPEC-portal-ui.md`](../SPEC-portal-ui.md) (approved 2026-11-26). Module map: [`CAPABILITIES.md`](../CAPABILITIES.md). Task checklist: [`portal-ui-todo.md`](portal-ui-todo.md). The portal-api plan ([`plan.md`](plan.md) / [`todo.md`](todo.md)) is still open, so this plan has its own files. When portal-api is done and archived, these files become `plan.md` and `todo.md`.

## Overview

Build `portal-ui/`, a single-page React app that drives the four portal-api endpoints, and add the one change it needs on the server: the CSP header on UI responses (U12). The UI only depends on the portal-api **contract**. Its tests inject a `fetch` stub, so Tasks 1–9 don't wait for portal-api to be built. Only the image check and the manual smoke (Tasks 10–11) need the real API.

There are two risks, and both come first.

- **Does the Vite build fit the CSP?** `script-src 'self'; style-src 'self'` with no inline code is strict. Tasks 1 and 2 put the header on the server and serve a real Vite build under it before any feature work, and `check:build` (U13) keeps it that way.
- **Does the test stack hold up?** That means jsdom, React, Testing Library and the repo's TypeScript and Vitest versions. Task 2 runs one rendered test and the coverage threshold in the new package before anything depends on it. `<dialog>` support in jsdom is checked in Task 7, the only place that needs it.

After that, the order is pure logic (API client, i18n), then a thin vertical UI slice (register with the URL shown once), then the other actions, then guarantees (key lifetime, accessibility) and packaging.

## Architecture Decisions

- **A standalone package, not an npm workspace.** `portal-ui/` has its own `package.json`, its own lockfile and its own `node_modules`. The root's `package.json` gains only `ui:*` scripts, so the server image's `npm ci --omit=dev` and the root `npm test` don't change.
- **Same versions as the root where they overlap:** `typescript`, `vitest`, `@vitest/coverage-v8` and `prettier`. React and Vite take their latest stable releases at install time, and the lockfile pins them. New packages are exactly those the spec lists (assumptions 2 and 9).
- **`callApi` is the only module that does I/O.** Components get `callApi` and the clipboard through props or a small context, with defaults set in `main.tsx`. Tests render `<App fetchFn={stub} clipboard={stub} />`.
- **The key never goes above `KeyForm` and `App`'s confirm ref.** `KeyForm` holds it in state, passes it to `onAction`, and clears it in `finally`. `App` keeps it in one `useRef` only while the confirm dialog is open, and sets the ref to `""` on close. Results hold no key.
- **A results reducer in `App`:** `{ kind: "idle" | "busy" | "result", action, result }`. Every new action replaces the previous result, which gives U2 and U6 (an old URL disappears) for free.
- **i18n is typed tables, not a library.** `en.ts` is `as const`. `es.ts` is `satisfies Record<keyof typeof en, …>`. Error texts are keyed by `UiErrorCode`, so a missing code fails `tsc`. Strings with variables are small functions (`(s: number) => …`).
- **The CSP value is an exported constant** in `src/http/static-ui.ts`, set by both middlewares, so the test compares it exactly.
- **The dev proxy rewrites `Host` and `Origin`** (in the Vite `proxy.configure` hook) to the origin from `PORTAL_DEV_API`, so H7 passes in development without any change to the server.

## Dependency Graph

```
T1 CSP header (src/http) ─────────────────────────────┐
T2 scaffold + build check ──┬─ T3 api.ts ─┐            │
                            └─ T4 i18n ───┼─ T5 slice: register + URL + copy
                                          │     ├─ T6 status
                                          │     ├─ T7 confirm + reissue/revoke
                                          │     └─ T8 language toggle
                                          └──────── T9 lifetime + a11y sweep
T1, T2, T9 + portal-api done ── T10 image + README ── T11 manual smoke
```

## Task List

### Phase 1: Risk first

- Task 1: U12. The CSP header on `staticUi` responses only.
- Task 2: scaffold `portal-ui/` (shell page, one rendered test, coverage gate, `check:build`), and serve the build under the CSP.

### Checkpoint A: the shell page served by `dev:http` with `PORTAL_UI_DIR=portal-ui/dist` has the CSP and shows no CSP violations in the browser console

### Phase 2: Features

- Task 3: `api.ts` and `validate.ts` (U8, U9).
- Task 4: i18n tables and helpers (U11 tables, dates).
- Task 5: the thin slice: `KeyForm`, `ResultPanel` and `CopyField` with register (U1, U2, U7, U8, U10).
- Task 6: status (U3).
- Task 7: confirm dialog, reissue and revoke (U4).
- Task 8: the language toggle across all states (U11).

### Checkpoint B: every action works in the browser through the Vite dev proxy, against `dev:http` with portal-api mounted if it's ready (otherwise checked with the stubs only). Review with the user.

### Phase 3: Guarantees and packaging

- Task 9: key and URL lifetime table test (U5, U6), accessibility (U14), coverage at 90% or more.
- Task 10: Dockerfile, `.dockerignore`, README and `CAPABILITIES.md` (U15).
- Task 11: the manual smoke (Success Criterion 5) with that day's sandbox key, then the final review.

### Checkpoint: Complete

All of the spec's Success Criteria are met.

## Risks and Mitigations

| Risk                                                                                                                | Impact | Mitigation                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vite emits something the CSP blocks (an inline module-preload helper, a `data:` asset, inlined CSS)                 | High   | Set `build.modulePreload: { polyfill: false }`, `assetsInlineLimit: 0` and `cssCodeSplit: false`. `check:build` scans the output (U13), and Checkpoint A loads it in a real browser under the real header.                 |
| jsdom has no working `HTMLDialogElement.showModal`                                                                  | Med    | `tests/setup.ts` adds a minimal `showModal`/`close` shim when it's missing. Real focus trapping and Escape are checked by hand in Task 11. The test still checks that Escape counts as cancel, through the `cancel` event. |
| TypeScript 7 or Vitest 5 don't work with the React plugin or Testing Library                                        | Med    | Task 2 proves the stack with one rendered test before any feature work. If it fails, stop and bring the version choice back to the user. Downgrading is an ask-first item.                                                 |
| The key survives somewhere in state or the DOM, for example a stale closure, the dialog ref or React DevTools props | High   | Only `KeyForm` and `App`'s ref hold the key, and both are cleared in `finally`/`close`. Task 9's table test covers every action × outcome. Mutation check: removing the `finally` clear must fail the test.                |
| An API message or body text reaches the DOM                                                                         | Med    | `callApi` returns only codes and numbers. U9 tests use responses whose bodies contain a canary string and assert it's absent from the DOM.                                                                                 |
| The H7 Origin check blocks the dev proxy                                                                            | Low    | The proxy rewrites `Host` and `Origin` (see Architecture Decisions). Checkpoint B uses it.                                                                                                                                 |
| portal-api isn't finished when UI work reaches Task 10                                                              | Low    | Tasks 1–9 use only stubs. Tasks 10 and 11 wait for portal-api's Checkpoint: Complete.                                                                                                                                      |
| The smoke needs a DCM key that resets daily                                                                         | Low    | Ask the user for that day's key before Task 11, and pass it only by pasting it into the page.                                                                                                                              |

## Parallelization

- Task 1 (server) and Task 2 (new package) don't share any files.
- Tasks 3 and 4 can run in parallel once Task 2 is done.
- Tasks 6, 7 and 8 each touch different components after Task 5, but they share `App.tsx` and the i18n tables, so they're done one after another to avoid conflicts.
- The whole UI track can run alongside portal-api's remaining tasks. The only shared area is `src/http/`, where Task 1 touches `static-ui.ts` and portal-api touches `request-log.ts`, `main.ts` and `config.ts`.

## Open Questions

None.
