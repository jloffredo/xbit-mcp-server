# Tasks: portal-ui

Spec: [`SPEC-portal-ui.md`](../../SPEC-portal-ui.md) · Plan: [`plan.md`](portal-ui-plan.md) · Map: [`CAPABILITIES.md`](../../CAPABILITIES.md)

**Standard verify for every UI task:** `npm run ui:test`, which runs the typecheck, the tests with coverage, the build and `check:build`. Tasks that touch `src/http/` or the root also run `npm run typecheck && npm test`. Tests are named with the spec's acceptance ids (`U4: …`).

**Shared test helper, from Task 5:** `portal-ui/tests/render-app.tsx` provides `renderApp({ lang?, responses })`. It renders `<App>` with:

- a `fetch` stub that answers from a queue of `{ status, headers?, body? | reject }` and records `{ url, init }`;
- a clipboard stub;
- `navigator.language` set to `lang`.

It returns the Testing Library queries, a `user` from `userEvent.setup()`, `calls` and `clipboard`.

---

## Phase 1: Risk first

- [x] **Task 1: U12. A CSP on UI responses only** (S)
  - **Result (2026-11-26):** `PORTAL_UI_CSP` is exported from `src/http/static-ui.ts` and checked against the spec's string, word for word. `skipReserved` sets it before `express.static` and removes it again if no file is found, so a dotfile, a missing asset or a non-HTML request that ends in the transport's 404 doesn't carry it. Running the tests first caught that `/.env` would otherwise have kept it. `spaFallback` sets it before `sendFile`. Note: a request with no `Accept` header for a missing file (`/missing.js`) gets `index.html` through the SPA fallback, as before Task 1, so it carries the CSP. That's correct, since it is a UI response. 4 new tests in `tests/http/portal-mounts.test.ts`. Mutation check: dropping the `removeHeader` fails the 404 case. H16 and Project Structure in `SPEC-http-transport.md` are updated. Unit: 687 passed. `src/http` lines 99.3%.
  - Description:
    - In `src/http/static-ui.ts`: export `PORTAL_UI_CSP`, the exact header string from U12. `skipReserved` sets it right before calling `express.static`, after the reserved-path check, and `spaFallback` sets it before `sendFile`. A reserved path that falls through to `next()` must not carry it.
    - In `SPEC-http-transport.md`: H16 gains "UI responses also carry the portal-ui CSP (SPEC-portal-ui U12)", and the `static-ui.ts` line under Project Structure is updated.
  - Acceptance (**U12**, in `tests/http/portal-mounts.test.ts` with the existing fixture directory):
    - `GET /`, `GET /assets/a.js` and an SPA-fallback path each carry exactly `PORTAL_UI_CSP`, plus all H12 headers.
    - `GET /mcp/x`, `GET /api/x`, `/healthz`, `/readyz` and a dotfile 404 carry no `Content-Security-Policy`.
    - With `PORTAL_UI_DIR` unset, no response carries it.
  - Verify: `npm test -- tests/http/portal-mounts.test.ts`, then `npm run typecheck && npm test -- --coverage`
  - Files: `src/http/static-ui.ts`, `tests/http/portal-mounts.test.ts`, `SPEC-http-transport.md`
  - Depends on: none

- [x] **Task 2: Scaffold `portal-ui/`, check the build, serve it under the CSP** (M)
  - **Result (2026-11-27):**
    - `typescript`, `@types/react` and `@types/react-dom` were approved by the user and added to spec assumption 9. Versions: React 19.3, Vite 8.4, Vitest 5.1, jsdom 31.
    - `check:build` is split in two. `scripts/check-build-rules.mjs` holds the pure rules, which are typechecked and unit-tested on in-memory files (`tests/check-build.test.ts`, 14 cases). `scripts/check-build.mjs` is the CLI that reads `dist/`. The CLI was also run by hand on temporary directories with an inline `<script>` and with a `style=` attribute: both exit 1 and name the rule.
    - The real React bundle contains `https://react.dev/errors/` and the MathML, XLink and XML namespace URIs, besides SVG. All of them are strings that are never fetched. U13 now lists them, matched exactly. A test caught that prefix matching let `http://www.w3.org/2000/svg.example.com` through.
    - The dev proxy uses `changeOrigin` (Host) plus `headers: { origin }` instead of a `configure` hook, with the same effect. It's untested until Checkpoint B.
    - `index.html` also sets `<meta name="referrer" content="no-referrer">`.
    - The existing `.gitignore` and `.prettierignore` entries (`node_modules/`, `dist/`, `coverage/`) already match inside `portal-ui/`, so neither file changed.
    - Results: `npm run ui:install && npm run ui:test` passes (15 tests, `check:build ok`). Root: typecheck, 687 tests and Prettier pass.
    - Checkpoint A, curl part: there's a preview server (the real `securityHeaders` + `staticUi` over `portal-ui/dist`) because `dev:http` needs MySQL, which isn't reachable from the host. `GET /` and the JS asset carry exactly the U12 header.
    - Checkpoint A, browser part: the user checked Chromium and Firefox, and neither console shows a CSP violation.
  - Description:
    - Create `portal-ui/package.json` with these scripts: `dev`, `build`, `typecheck`, `test`, `check:build`, and `ui-test`, which runs all of them in order.
      - Dependencies: `react` and `react-dom`.
      - Dev dependencies: `vite`, `@vitejs/plugin-react`, `typescript`, `vitest`, `@vitest/coverage-v8`, `@testing-library/react`, `@testing-library/user-event`, `jsdom`, `@types/react` and `@types/react-dom`.
      - The `@types/*` packages come with React. If you consider them a new dependency, confirm them with the user before installing.
    - Create `tsconfig.json` (strict, `noUncheckedIndexedAccess` and `jsx: react-jsx`, as in the root).
    - `vite.config.ts`:
      - the React plugin;
      - `build.modulePreload.polyfill: false`, `assetsInlineLimit: 0` and `cssCodeSplit: false`;
      - a dev proxy for `/api` to `PORTAL_DEV_API` that rewrites `Host` and `Origin`.
    - `vitest.config.ts`: jsdom, `tests/setup.ts`, and coverage of at least 90% of lines in `src/**` with `src/main.tsx` excluded.
    - `index.html`: `<title>xBit MCP portal</title>`, a `<noscript>` notice, `<div id="root">` and one `<script type="module" src="/src/main.tsx">`.
    - `src/main.tsx`, `src/App.tsx` (a header only for now) and `src/styles.css`.
    - `scripts/check-build.mjs` (U13): scan `dist/index.html` and `dist/assets/*` with the rules in U13, and exit non-zero listing each file and rule that fails.
    - The root `package.json` gains `ui:install`, `ui:dev`, `ui:build` and `ui:test`. Add `portal-ui/node_modules` and `portal-ui/dist` to `.gitignore`. Prettier's ignore list skips `portal-ui/dist`.
  - Acceptance:
    - `npm run ui:install && npm run ui:test` passes, with one test showing the heading "xBit MCP portal".
    - `check:build` fails on a hand-made `dist/index.html` that has an inline `<script>` and on one that has a `style=` attribute. Both are covered by a small test of the script against temporary directories.
    - **Checkpoint A (by hand):**
      - Run `npm run ui:build`, then `PORTAL_UI_DIR=portal-ui/dist npm run dev:http` (or the compose stack with the directory mounted).
      - `curl -sI /` shows the U12 header.
      - The page loads in Chromium and Firefox with no CSP violations in the console.
  - Verify: the standard verify; `npm run typecheck && npm test` (the root is unchanged apart from its scripts); the Checkpoint A steps
  - Files: `portal-ui/` (config files, `index.html`, `src/main.tsx`, `src/App.tsx`, `src/styles.css`, `scripts/check-build.mjs`, `tests/setup.ts`, `tests/app.test.tsx`, `tests/check-build.test.ts`), `package.json`, `.gitignore`, `.prettierignore`
  - Depends on: Task 1 (for Checkpoint A only)

### Checkpoint A

- [x] The shell page is served with the U12 CSP and shows no violations in two browsers. The test stack (TS, Vitest, jsdom and React) works.

---

## Phase 2: Features

- [x] **Task 3: `api.ts` and `validate.ts`** (M)
  - **Result (2026-11-27):**
    - `RegistrationResult` is a union on a `kind` field (`created`, `reissued`, `updated`, `revoked`, `status`). The status variants carry `registered`, and `registered: true` adds `timestamps`. Each guard checks both the HTTP status and the body: `created` must come with 201, the others with 200.
    - `dcmUserId` must be a safe integer and `username` non-empty. `mcpUrl` must parse as an `http:` or `https:` URL. Timestamps must parse as dates, and `lastUsedAt` may be `null`.
    - Error codes are matched against a `Set`, so `"constructor"` isn't taken as a known code. A body that fails to read counts as no body.
    - Added `redirect: "error"` to the request, because following a redirect would resend the key. A redirect gives `network`.
    - `Retry-After` must be whole seconds. `"30"` and `" 5 "` give a wait; `"soon"`, an HTTP date, `"1.5"`, `"-1"` and `""` don't.
    - 71 new tests in `tests/api.test.ts`. `api.ts` and `validate.ts` have full line coverage, and `ui-test` passes.
  - Description:
    - `isPlausibleKey(s)`: 1–1024 characters, each from `!` to `~` (P7).
    - `callApi(action, apiKey, fetchFn)`:
      - It sends a `POST` to the action's path, with `Content-Type: application/json`, the body `JSON.stringify({ apiKey })`, `credentials: "same-origin"` and `cache: "no-store"`.
      - For a 2xx, it checks the body with the type guard for that action. Each guard copies only the contract's fields.
      - For an error, it maps `error.code` to a known code, or else falls back to the status (403 → `blocked`, 429 → `rate_limited`, 502/503/504 → `server_error`, other → `unexpected_response`).
      - A rejected `fetch` → `network`.
      - It parses `Retry-After` when it's a whole number of seconds.
      - It never throws.
  - Acceptance (**U8**, **U9**):
    - Each action posts to its own path with exactly the body `{"apiKey":"k"}`.
    - Every portal-api error code maps to itself.
    - These give their fallback code: a JSON-RPC 403 body, HTML 502, empty 500, non-JSON 200, a 201 with no `mcpUrl` (`unexpected_response`) and a `fetch` rejection (`network`).
    - `Retry-After: 30` → `30`; `Retry-After: soon` → absent.
    - A canary string in any response body never appears in the returned value.
    - A success body with extra fields comes back without them.
  - Verify: `npm --prefix portal-ui test -- tests/api.test.ts`, then the standard verify
  - Files: `portal-ui/src/api.ts`, `portal-ui/src/validate.ts`, `portal-ui/tests/api.test.ts`
  - Depends on: Task 2

- [x] **Task 4: i18n tables and helpers** (S)
  - **Result (2026-11-27):**
    - Both tables are typed by one `Messages` interface in `src/i18n/messages.ts`, which is a new file. Error texts are `Record<UiErrorCode, string>`. Strings with variables are functions, as in the plan: `account(username, id)` and `errorsWithWait[code](seconds)`.
    - That replaces the `t(lang, key, vars?)` sketched above with `messagesFor(lang)` plus `errorText(lang, code, retryAfterSec?)`.
    - Mutation check: deleting a top-level key from `es.ts`, or one error code, fails `tsc` (TS2741).
    - `formatDate` doesn't use `dateStyle`/`timeStyle`, because `Intl.DateTimeFormat` throws a TypeError when they're combined with `timeZoneName`. It lists the parts one by one instead (year, short month, day, hour, minute, short zone name).
    - `formatDate` uses `navigator.language` when it's in the current language, so `es-AR` keeps its date order. Otherwise it uses `en` or `es`. An invalid tag falls back to the language.
    - The Spanish texts use neutral `tú` forms, not voseo.
    - 26 tests in `tests/i18n.test.ts`. `src/i18n` has full line coverage, and `ui-test` passes (112 tests).
  - Description:
    - `i18n/en.ts` and `i18n/es.ts` hold every UI string. That covers:
      - the header and explanation;
      - the field label, the show/hide toggle and the button labels;
      - the confirm dialogs;
      - every result message;
      - "Never";
      - "Copied" and the copy fallback;
      - an error text for each `UiErrorCode`, with the `Retry-After` variant.
    - The product name is "xBit MCP portal" in both languages.
    - `pickLanguage(navigatorLanguage)`, `t(lang, key, vars?)` and `formatDate(lang, iso)`. `formatDate` uses `Intl.DateTimeFormat` with `dateStyle: "medium"`, `timeStyle: "short"` and `timeZoneName: "short"`.
  - Acceptance (**U11**, the table parts):
    - `es-AR`, `es` and `ES` → `es`; `en-US`, `fr` and an empty string → `en`.
    - Both tables have the same keys: `tsc` enforces it, and a test asserts it too.
    - Every `UiErrorCode` has a non-empty text in both languages.
    - `formatDate` output includes a time zone.
  - Verify: `npm --prefix portal-ui test -- tests/i18n.test.ts`, then the standard verify
  - Files: `portal-ui/src/i18n/en.ts`, `portal-ui/src/i18n/es.ts`, `portal-ui/src/i18n/index.ts`, `portal-ui/tests/i18n.test.ts`
  - Depends on: Task 2

- [x] **Task 5: Thin slice: key form, register, the URL shown once, copy** (M)
  - **Result (2026-11-27):**
    - `App` takes `fetchFn` and `clipboard`. `clipboard: null` means "no clipboard": `undefined` would fall back to `navigator.clipboard`, where user-event installs its own stub, so the "missing" case couldn't otherwise be tested.
    - The results state is a plain `useState`, not a reducer. U10 is held by a ref, so a second click in the same tick can't start a request, and by `disabled` buttons. A mounted ref drops late responses.
    - While busy, the form has `aria-busy`, the pressed button has `aria-busy="true"`, and a `role="status"` line says "Working…".
    - Enter in the key field submits nothing. `onSubmit` only calls `preventDefault`.
    - The URL field selects its text on focus.
    - `ResultPanel` renders `created`, `reissued`, `updated` and errors. Status and revoke results show only the account line, until Tasks 6 and 7.
    - Reissue and revoke call the API without confirming until Task 7. That's acceptable only because no image serves the UI yet (Task 10).
    - The styles use CSS system colors only (`Canvas`, `CanvasText`, `ButtonFace`, `Highlight`), with no colors of our own, so they follow light and dark mode. Contrast is still checked by hand in Task 11.
    - Mutation check: removing `setKey("")` from `finally` fails 6 tests.
    - Tests: 15 in `register.test.tsx`, 5 in `copy.test.tsx`, and `ui-test` passes (134 tests). Coverage: 99.3% of lines, and the only line left uncovered is the placeholder branch.
  - Description:
    - `KeyForm`:
      - a labelled password input, with `autoComplete="off"`, `spellCheck={false}` and no `name`;
      - a show/hide toggle and the four `type="button"` buttons;
      - `onSubmit` calls `preventDefault`;
      - `run()` follows the spec's Code Style excerpt.
    - `App`: the results reducer and the busy flag, with an "ignore if unmounted" guard.
    - `ResultPanel` with `aria-live="polite"`, showing errors with `role="alert"`, for the `created` and `updated` results and for errors.
    - `CopyField`: a read-only input and Copy, using the injected clipboard, showing "Copied" for 2 s (fake timers), with the select-and-hint fallback.
    - `tests/render-app.tsx` (see the top of this file).
    - Status, reissue and revoke are wired to `callApi` but show only a placeholder result until Tasks 6 and 7.
  - Acceptance (**U1**, **U2**, **U7**, **U8**, **U10**):
    - Register with `" k "` sends `{"apiKey":"k"}` once.
    - A 201 shows the account line, the URL and the warning.
    - A 200 `updated` shows the updated text and no URL field, even if a URL was showing before.
    - An empty or invalid key shows the inline error, sends nothing and empties the field.
    - A double click while a request is in flight sends one request.
    - Copy writes exactly the URL. If the clipboard rejects, the field's text is selected and the hint shows.
    - Unmounting while a request is in flight gives no React warning.
  - Verify: `npm --prefix portal-ui test -- tests/register.test.tsx tests/copy.test.tsx`, then the standard verify
  - Files: `portal-ui/src/KeyForm.tsx`, `portal-ui/src/App.tsx`, `portal-ui/src/ResultPanel.tsx`, `portal-ui/src/CopyField.tsx`, `portal-ui/tests/render-app.tsx` (+ `register.test.tsx`, `copy.test.tsx`)
  - Depends on: Tasks 3 and 4

- [x] **Task 6: Status** (S)
  - **Result (2026-11-27):**
    - `ResultPanel` renders the five timestamps as a `<dl>` in contract order. Each value is a `<time dateTime=iso>` formatted by `formatDate`, and `lastUsedAt: null` shows "Never", with no `<time>` element.
    - `registered: false` shows the message and the hint. A body missing a timestamp shows the unexpected-response alert, and no account line or terms.
    - 5 tests in `status.test.tsx`, Spanish included (`es-AR` date order).
  - Description: `ResultPanel` renders `registered: true` with the five labelled timestamps through `formatDate`, `lastUsedAt: null` as "Never", and `registered: false` with its hint.
  - Acceptance (**U3**): both shapes render. The time-zone label shows. "Never" shows for `null`. No timestamp field is invented when the body leaves one out (a 2xx body missing a field is `unexpected_response`, as in Task 3).
  - Verify: `npm --prefix portal-ui test -- tests/status.test.tsx`, then the standard verify
  - Files: `portal-ui/src/ResultPanel.tsx`, `portal-ui/tests/status.test.tsx`
  - Depends on: Task 5

- [x] **Task 7: Confirm dialog, reissue and revoke** (M)
  - **Result (2026-11-27):**
    - `ConfirmDialog` mounts only while a confirm is pending. It calls `showModal()` on mount, closes on unmount and focuses Cancel.
    - Its `cancel` event (Escape) calls `preventDefault` and counts as Cancel, so React stays the only thing that closes it.
    - `App` holds `{ action, key, resolve, opener }` in one ref, cleared on every close path and on unmount. `resolve` settles KeyForm's `onAction`, whose `finally` empties the field.
    - Focus goes back to the opener in an effect, once the dialog is gone and the request (if any) is done, because a disabled button can't take focus.
    - A click on any action while a confirm is pending is ignored.
    - `tests/setup.ts` shims `showModal` and `close`, because jsdom 31 has neither. Escape is tested by dispatching the `cancel` event. The focus trap and the backdrop are browser features, checked at Checkpoint B.
    - Mutation checks, each failing tests: no focus on Cancel (2 tests); no pending guard (2); no focus return (6); no `preventDefault` on cancel (2); Cancel still sends (4).
    - Flaky test fixed: the "Copied for 2 s" test used `shouldAdvanceTime`, and under full-suite load real time pushed the fake clock past 2000 ms. It now uses fully fake timers and clicks with `fireEvent`, because user-event's own timers stall under them. Five full runs in a row passed.
    - 14 tests in `confirm.test.tsx`. `ui-test` passes (153 tests, 100% of lines).
  - Description:
    - `ConfirmDialog` is a native `<dialog>` opened with `showModal()`. Focus starts on Cancel. Confirm and Cancel are real buttons, and the `cancel` event (Escape) counts as Cancel.
    - `App` keeps the key in a ref only while the dialog is open, clears it on every close path and returns focus to the button that opened the dialog.
    - Add the `showModal`/`close` shim to `tests/setup.ts` when jsdom lacks them.
    - Results: `reissued` reuses `CopyField`; `revoked` shows its message.
  - Acceptance (**U4**):
    - Reissue and revoke send nothing until Confirm.
    - Cancel and Escape send nothing, close the dialog, return focus and leave the field empty.
    - Confirm sends exactly one request to the right path.
    - `reissued` shows the new URL and replaces any old one.
    - A 404 `not_registered` shows its text.
  - Verify: `npm --prefix portal-ui test -- tests/confirm.test.tsx`, then the standard verify
  - Files: `portal-ui/src/ConfirmDialog.tsx`, `portal-ui/src/App.tsx`, `portal-ui/src/ResultPanel.tsx`, `portal-ui/tests/setup.ts`, `portal-ui/tests/confirm.test.tsx`
  - Depends on: Task 5

- [x] **Task 8: Language toggle** (S)
  - **Result (2026-11-27):**
    - The toggle is one `<button>` in the header's title row. It doesn't use `aria-pressed`, because its label changes instead.
    - It shows the other language's name in that language ("Español" / "English") and carries that `lang` attribute. Its `aria-label` ("Cambiar a español" / "Switch to English") contains the visible text, so the WCAG label-in-name check passes.
    - The language lives in `App` state. Every component already took `lang` as a prop, so the current result, an open dialog and the dates re-render on a switch.
    - In a browser, the modal dialog makes the toggle unreachable while it's open. The test switches through `fireEvent` to show that the dialog would follow anyway.
    - Mutation check: writing to `localStorage` in the toggle fails the "nothing is stored" test, which also spies on the `document.cookie` setter and checks the URL.
    - 8 tests in `tests/i18n.test.tsx`. `ui-test` passes (161 tests, 100% of lines).
  - Description: the header gets a toggle (a `<button>` with `aria-pressed`, or a pair of buttons) that switches the language for the visit. It sets `document.documentElement.lang`, re-renders the current result and an open dialog in the new language, and stores nothing.
  - Acceptance (**U11**, the rest):
    - With `navigator.language = "es-AR"`, the first render is Spanish and `<html lang="es">`.
    - The toggle switches the labels, an open confirm dialog and a shown error or status result, with the dates re-formatted.
    - The storage spies record no writes.
  - Verify: `npm --prefix portal-ui test -- tests/i18n.test.tsx`, then the standard verify
  - Files: `portal-ui/src/App.tsx`, `portal-ui/src/i18n/index.ts`, `portal-ui/tests/i18n.test.tsx`
  - Depends on: Tasks 5 and 7

### Checkpoint B

- [x] Run `npm run dev:http` (with the portal-api router mounted if portal-api has reached its Checkpoint A, otherwise skip the live part) and `npm run ui:dev`. Every action works through the proxy in one browser, in both languages. Review with the user before Phase 3.
  - **Result (2026-11-27):** the user reported that Checkpoint B passed. Their checklist was every action through the proxy against the compose stack, in both languages, plus the dialog's focus trap, backdrop and focus return.
  - **How (2026-11-27):** instead of `dev:http`, the Vite proxy points at the running compose stack, which has portal-api.
    - Commands: `docker compose -f deploy/compose.yaml cp caddy:/data/caddy/pki/authorities/local/root.crt <scratch>/caddy-root.crt`, then `NODE_EXTRA_CA_CERTS=<scratch>/caddy-root.crt PORTAL_DEV_API=https://localhost:8443 npm run ui:dev`.
    - Checked: through the proxy, a POST with `Origin: http://localhost:5173` gets portal-api's own `invalid_request`, so it passed H7 and reached the router.
    - The dev server doesn't send the U12 CSP. That was checked at Checkpoint A.

---

## Phase 3: Guarantees and packaging

- [x] **Task 9: Key and URL lifetime, accessibility, coverage** (M)
  - **Result (2026-11-27):**
    - **Table test:** `key-lifetime.test.tsx` has 74 cases, 4 actions × 18 outcomes plus a cancelled confirm for reissue and revoke. The outcomes are success, the 13 API codes, a codeless 403, an HTML 502, a network reject and an invalid key. Error bodies echo both canaries in `message`, as a broken proxy might.
    - **What each case checks:** the key appears only in the one request body, or nowhere when nothing is sent. It's not in the DOM, the input or React state, and nothing any spy recorded contains it. Spies cover `Storage.prototype.setItem`, the `document.cookie` setter, `console.log/info/warn/error/debug`, `history.pushState/replaceState` and the location; both storages must also stay empty. The URL canary is absent from every spy, and shown only after a register or reissue success.
    - **React state check:** the new `reactStateContains` in `tests/spies.ts` walks the hook state and props of every component, starting from the FiberRoot's _current_ tree. A self-test shows it finds the key while it's typed and the URL while it's shown. `location.assign` can't be spied on in jsdom, so the href is compared instead.
    - **Finding, accepted:** right after an action, React's previous (alternate) fiber tree still holds the key in `KeyForm`'s old state. It's cleared on `KeyForm`'s next render. Nothing on the page can read it, and it's no different from the key string staying in the JS heap until garbage collection (as the request body does too). U5's "no component state" is checked on the current tree.
    - **Mutation checks** (made, then reverted): removing `setKey("")` from `finally` fails 75 of 77 cases; adding `console.log(key)` fails 70; not clearing the dialog's pending ref fails 36 tests across the suite.
    - **Accessibility:** `a11y.test.tsx` covers labels, real `type="button"` buttons, the polite live region with its alert inside, the busy state, and a keyboard-only flow. The flow goes Tab → type → Enter to register, then Space on Copy, then reissue with the dialog cancelled and confirmed. Escape is the dispatched `cancel` event, because jsdom doesn't map the key.
    - The storage and cookie spies moved to `tests/spies.ts` and are shared with `i18n.test.tsx`.
    - `ui:test` passes (242 tests, 100% of lines).
  - Description:
    - `tests/key-lifetime.test.tsx` is a table test over each action (register, status, reissue, revoke) × each outcome: success, every error code, a codeless 403, HTML 502, a network reject, an invalid key, and a cancelled confirm (for the two confirm actions).
    - Spies go on `Storage.prototype.setItem`, a `document.cookie` setter, `console.*`, `history.pushState`/`replaceState` and `location.assign`.
    - `tests/a11y.test.tsx` covers:
      - every input found by its label;
      - the busy state reported through `aria-busy` or the disabled state;
      - the live region and the alert role;
      - a full keyboard-only flow (Tab to the field, type, Tab to a button, Enter, then a confirm dialog with Escape).
  - Acceptance (**U5**, **U6**, **U14**):
    - After each case, the key's canary appears only in the one recorded request body. It's absent from `document.body.innerHTML`, the input's value, every spy and the `fetch` stub's other fields.
    - The `mcpUrl` canary is absent from every spy.
    - Mutation checks (made by hand, then reverted, with the result noted here): removing `setKey("")` from `finally` fails the test; adding `console.log(key)` fails it.
    - Coverage of `portal-ui/src/**` is at least 90% of lines.
  - Verify: the standard verify with coverage
  - Files: `portal-ui/tests/key-lifetime.test.tsx`, `portal-ui/tests/a11y.test.tsx`, plus small fixes in `portal-ui/src/*` if they're needed
  - Depends on: Tasks 6–8

- [x] **Task 10: Image, compose, README** (M)
  - **Result (2026-11-27):**
    - **Dockerfile:** the `ui-build` stage copies only `portal-ui`'s package files, `index.html`, `tsconfig.json`, `vite.config.ts`, `src/` and `scripts/`, with no tests. It runs `npm run build && npm run check:build`, so the image build fails if the output wouldn't fit the CSP.
    - **Runtime stage:** `COPY --from=ui-build … ./portal-ui` and `ENV PORTAL_UI_DIR=/app/portal-ui`.
    - **`.dockerignore`:** allows `portal-ui/`, and excludes its `node_modules`, `dist`, `coverage` and `tests`.
    - `deploy/compose.yaml` is unchanged, because nothing there overrides `PORTAL_UI_DIR`.
    - **README:** a new "Portal: the web page for users" section under HTTP mode, the `app` row in the Compose table, and the project layout.
    - **`CAPABILITIES.md`:** `portal-ui` is "built; manual smoke pending", and the `portal-ui/` dev dependencies are listed.
    - **U15 on the rebuilt compose stack:**
      - `GET /` and the JS asset are 200 with exactly the U12 CSP.
      - `POST /api/v1/registration` with a malformed key gets 400 `invalid_request`, and with a well-formed fake key gets 401 `key_rejected`, the latter checked with the DCM sandbox.
      - `/mcp/<bad token>` gets 404 with no CSP. `/healthz` gets 200.
      - The image still has `dist/index.js` (stdio, which starts and reports its missing config) and the three vault commands.
    - **Checks:** `npm run build`, typecheck, `npm test` (687), `npm run test:integration` (118) and `npm run ui:test` (242) all pass.
  - Description:
    - `Dockerfile`: a `ui-build` stage (`node:22-alpine`, `npm ci` and `npm run build` in `portal-ui/`).
    - The runtime stage gets `COPY --from=ui-build /app/portal-ui/dist /app/portal-ui` and `ENV PORTAL_UI_DIR=/app/portal-ui`.
    - `.dockerignore` allows `portal-ui/`, but excludes `portal-ui/node_modules` and `portal-ui/dist`.
    - `deploy/compose.yaml` changes only if something there overrides `PORTAL_UI_DIR`.
    - The README gets a "Portal" section: what users do (in English, with a note that the UI is also in Spanish), `ui:dev`, `ui:build`, and the image serving it at `/`.
    - In `CAPABILITIES.md`, the `portal-ui` row says "built".
  - Acceptance (**U15**):
    - `docker compose -f deploy/compose.yaml up --build` serves `/` with the U12 CSP and the page loads.
    - `curl /api/v1/registration` with a bad key gets the portal-api 401 JSON.
    - `/mcp/<bad token>` is unchanged (404).
    - `/healthz` is OK.
    - The server image still runs stdio and the vault commands, as before.
  - Verify: `npm run build && npm run typecheck && npm test && npm run test:integration`, `npm run ui:test`, and the compose steps above
  - Files: `Dockerfile`, `.dockerignore`, `README.md`, `CAPABILITIES.md`, optionally `deploy/compose.yaml`
  - Depends on: Tasks 1, 2 and 9, and portal-api Checkpoint: Complete

- [x] **Task 11: Manual smoke and final review** (S)
  - **Code review (2026-11-27), done.** I reviewed `portal-ui/src/**` myself, by reading it; no review agent was used. Two findings were fixed, each with a test that fails on the old code:
    1. **The dialog could close without our knowing.** Chromium's close watcher can close a modal on a repeated Escape without a cancelable `cancel` event. React would then still think the dialog was open, with the key in the pending ref. `ConfirmDialog` now also maps the native `close` event to Cancel. That's a no-op after a Confirm or Cancel, because nothing is pending then. The test closes the dialog with `close()` only, then checks with a canary that the field is empty and the key is gone from React state. Without `onClose`, 2 tests fail.
    2. **Focus didn't return in Safari.** The opener was read from `document.activeElement`, but Safari (and Firefox on macOS) don't focus a button on click, so focus would have gone back to the key field or `<body>`. `KeyForm` now passes the pressed button (`e.currentTarget`) to `onAction`. A test clicks without moving focus, as Safari does.
    - Looked at and left as is:
      - Disabled buttons use `opacity: 0.6`. WCAG 1.4.3 exempts inactive controls.
      - The copy status is a `role="status"` nested in the result's live region. That's allowed.
      - A pending confirm's promise is never settled if the app unmounts. `KeyForm` is gone by then, and the ref is cleared on unmount.
    - `ui:test` passes (245 tests).
  - **Manual smoke (2026-11-27):** the user ran Success Criterion 5 on the compose stack in Firefox and Chromium, with that day's sandbox key, and reported every step passed: register + `xbit_whoami` from Claude Code, reload, update, status, reissue (old URL 404), revoke (URL 404), wrong key in both languages, CSP with no violations, and empty storage and cookies.
  - **Contrast (U14), 2026-11-27:** while checking contrast, the user asked for a light/dark toggle, which became U16 and Task 12. With it built, the user checked contrast in both modes and reported it fine.
  - Description:
    - Ask the user for that day's DCM sandbox key (it resets daily).
    - Run Success Criterion 5 on the compose stack in Firefox and Chromium, and record each step's result here.
    - Check the contrast once (U14).
    - Run a code review of the module diff.
  - Acceptance: every step of Success Criterion 5 passes. The key is never pasted anywhere but the page. Findings are fixed or recorded with the user's decision.
  - Verify: the recorded smoke results; `npm run ui:test`; `npm test`; `npm run test:integration`
  - Files: `tasks/todo.md`, plus fixes if any are needed
  - Depends on: Task 10

- [x] **Task 12: Theme toggle (U16)** (S) — added 2026-11-27 at the user's request, from the Task 11 contrast check
  - **Result (2026-11-27):**
    - `src/theme.ts` has `useSystemTheme()`, a `useSyncExternalStore` over the media query that falls back to light when `matchMedia` is missing (jsdom has none).
    - The button sits after the language toggle, so the keyboard tab order in `a11y.test.tsx` is updated. On unmount, `data-theme` is removed.
    - 8 tests in `theme.test.tsx`. Mutation check: ignoring the system theme fails 3 of them.
    - `ui:test` passes (253 tests). The README's Portal section mentions the toggle.
  - **Change (2026-11-27, user request):** the label now names the theme the button switches to: "Dark theme" / "Tema oscuro" while light, "Light theme" / "Tema claro" while dark. That's the same pattern as the language toggle. `aria-pressed` was removed, because a changing label plus a pressed state contradict each other for screen readers. U16 is updated. Mutation check: a fixed label fails 4 of the 8 theme tests. `ui:test` passes (253).
  - Description:
    - `App` keeps `theme: "light" | "dark" | null`, where `null` means "follow the system". The effective theme comes from `matchMedia("(prefers-color-scheme: dark)")` through `useSyncExternalStore`, so a system change is followed until the user toggles.
    - The header gets a `<button>` that names the theme it switches to (see the change below). The toggle sets `document.documentElement.dataset.theme`, and the CSS maps `[data-theme]` to `color-scheme`.
    - No storage. Where `matchMedia` is missing, the theme is light.
  - Acceptance (**U16**):
    - With the system dark, the button is pressed and `<html>` has no `data-theme`. A system change flips `aria-pressed`.
    - A click sets `data-theme` to the opposite, and a second click flips it back.
    - The label is in both tables.
    - The storage spies record no writes, and `check:build` still passes.
  - Verify: `npm --prefix portal-ui test -- tests/theme.test.tsx`, then the standard verify
  - Files: `portal-ui/src/App.tsx`, `portal-ui/src/styles.css`, `portal-ui/src/i18n/{messages,en,es}.ts`, `portal-ui/tests/theme.test.tsx`, `SPEC-portal-ui.md`
  - Depends on: Task 8

### Checkpoint: Complete

- [x] All of the spec's Success Criteria are met, and the user has reviewed the result.
  - **Closed 2026-11-27.** Final run: root typecheck, `npm test -- --coverage` (687, `src/http` at 99.3% of lines), `npm run build`, `npm run ui:test` (253 tests, 100% of lines, `check:build` ok), and Prettier pass. `npm run test:integration` (118) last passed at Task 10, and the root code hasn't changed since. U1–U16 each have a named test or check. The manual smoke and the contrast check were done by the user.
