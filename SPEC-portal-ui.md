# Spec: portal-ui

Module `portal-ui` of the multi-user initiative (see [`CAPABILITIES.md`](CAPABILITIES.md)). Status: **approved 2026-11-26; done 2026-11-27**. Plan (done, archived): [`tasks/archive/portal-ui-plan.md`](tasks/archive/portal-ui-plan.md). It depends only on the request and response contract in [`SPEC-portal-api.md`](SPEC-portal-api.md) (approved). `http-transport` serves the build through `PORTAL_UI_DIR` (H16). This spec also adds one small http-transport change: a Content-Security-Policy on UI responses (U12).

## Assumptions

1. **A separate package in `portal-ui/`.** It has its own `package.json` and `package-lock.json`, its own `tsconfig.json` and its own Vitest config. The root package and the root `tsconfig.json` don't include it. The root only gets `ui:*` scripts that call `npm --prefix portal-ui`.
2. **React + Vite + TypeScript, with nothing else at runtime.** `react`, `react-dom`, `vite` and `@vitejs/plugin-react` are already approved. There's no router, no state library, no CSS framework, no web fonts, no analytics and no third-party script or request. The page is a single screen.
3. **The key is cleared after each action.** _(Decided 2026-11-26.)_ The DCM key lives only in React state, for the time between the user pressing an action button and that request finishing. That includes the time a confirm dialog is open. After that, the field is emptied whatever the outcome. It's never written to `localStorage`, `sessionStorage`, IndexedDB, a cookie, the URL or the console.
4. **The MCP URL is shown once.** An `mcpUrl` from a 201 or a reissue response stays in React state until the page is left or reloaded, or until another action replaces it. This matches the API, which never returns it again.
5. **English and Spanish.** _(Decided 2026-11-26.)_ The language starts from `navigator.language`: `es*` gives Spanish, anything else gives English. A visible toggle switches it for the current visit only, because nothing is stored. The UI never shows the API's English `message`. It maps each `error.code` to its own text in the current language.
6. **Same origin only.** The UI calls `/api/v1/...` with relative URLs. It sends `Content-Type: application/json` and the body `{ "apiKey": "<key>" }`, with no credentials mode and no custom headers. The browser adds the same-origin `Origin`, which the transport accepts (H7).
7. **Strict CSP on UI responses.** _(Decided 2026-11-26.)_ http-transport adds a fixed `Content-Security-Policy` to every response that `staticUi` sends (files and the SPA fallback), and to those only. `/mcp`, `/api` and the health endpoints don't change. The build therefore has no inline scripts, no inline styles and no `style=` attributes.
8. **Native forms, with JavaScript required.** The page works without JavaScript only to the extent that it shows a short `<noscript>` notice. Inputs have no `name` attribute, and the CSP sets `form-action 'none'`. So if a form is ever submitted without the script, the browser can't put the key in a URL or a request.
9. **Test tooling.** _(Decided 2026-11-26.)_ The dev dependencies of `portal-ui/` are `vitest`, `@vitest/coverage-v8`, `@testing-library/react`, `@testing-library/user-event` and `jsdom`. `typescript`, `@types/react` and `@types/react-dom` are dev dependencies too _(approved 2026-11-27)_. There's no Playwright and no browser e2e. The copy button and the CSP are checked by hand in the smoke test (Success Criterion 5).

## Objective

Give a DCM user a page where they paste their DCM API key and can:

- get their personal MCP URL;
- replace the stored key (the URL stays the same);
- see their registration's status;
- get a new URL;
- delete the registration.

Each of these uses one call to the portal-api contract. The page confirms which DCM account the key belongs to (`username` and `dcmUserId`), shows a new URL once with a copy button, and explains every error in plain words. It never keeps the key longer than one request.

**Users:** people who use DCM, not developers. They know their DCM key and want to paste a URL into Claude, or into another MCP client.

### Screen

There's one page, with three parts from top to bottom:

1. **Header:** the title, the language toggle, the theme toggle (U16) and a one-line explanation.
2. **Key form:** one key field (`type="password"`, `autocomplete="off"`, `spellcheck="false"`) with a show/hide toggle, and four action buttons:

   | Button (en)                     | Calls                               | Confirm first                                                 |
   | ------------------------------- | ----------------------------------- | ------------------------------------------------------------- |
   | **Get my MCP URL / Update key** | `POST /api/v1/registration`         | no                                                            |
   | **Check status**                | `POST /api/v1/registration/status`  | no                                                            |
   | **Get a new URL**               | `POST /api/v1/registration/reissue` | yes: "Your current URL stops working immediately."            |
   | **Delete registration**         | `POST /api/v1/registration/revoke`  | yes: "Your URL stops working and your stored key is deleted." |

3. **Result panel:** the result of the last action, which replaces the one before it. It's announced through an `aria-live="polite"` region, and errors use `role="alert"`.

| Response                       | Result panel shows                                                                                                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 201 `created` / 200 `reissued` | The account line ("DCM account: `username` (#`dcmUserId`)"), then the `mcpUrl` in a read-only field with a **Copy** button, and the warning "Save this URL now. It won't be shown again. Anyone with it can read DCM as you." |
| 200 `updated`                  | The account line, then "Key updated. Your existing URL keeps working." If the user lost the URL, a hint points to **Get a new URL**.                                                                                          |
| 200 `registered: true`         | The account line, then the five timestamps in the user's locale and time zone. `lastUsedAt: null` shows "Never".                                                                                                              |
| 200 `registered: false`        | The account line, then "No registration yet", with a hint pointing to **Get my MCP URL**.                                                                                                                                     |
| 200 `revoked`                  | The account line, then "Registration deleted. Your URL no longer works."                                                                                                                                                      |
| An error                       | The text for that code (see "Errors in the UI").                                                                                                                                                                              |

While a request is in flight, all buttons are disabled and the pressed button shows a busy state. One request at a time.

### Errors in the UI

The UI maps errors in this order:

1. If the body has an `error.code` the UI knows, it shows that code's text in the current language. The texts follow the API table's meaning, but the UI owns the wording.
2. Otherwise it goes by the status alone: 403 → "The request was blocked (wrong address?)", 429 → rate limited, 502, 503 or 504 → "Try again later", any other status → generic.
3. If `fetch` rejects (network failure) → "Could not reach the server."

For `rate_limited` and `vault_unavailable`, the text includes the wait from `Retry-After` when that header holds a whole number of seconds. The UI never shows the response body, the status text or an exception message.

### Acceptance

- **U1. Register.** A valid key with no entry sends exactly one `POST /api/v1/registration` with body `{"apiKey":"<trimmed key>"}`. On 201 the panel shows the account line, the `mcpUrl` in a read-only input and the once-only warning.
- **U2. Update.** A 200 `updated` shows "Key updated…" and no URL field. Any URL still on screen from an earlier action is cleared.
- **U3. Status.** `registered: true` shows all five timestamps, formatted with `Intl.DateTimeFormat` in the current language with the time zone shown, and a `null` `lastUsedAt` shows "Never". `registered: false` shows the not-registered message.
- **U4. Reissue and revoke confirm first.** Pressing either button opens a confirm dialog (native `<dialog>`, with focus moved into it), and nothing is sent until the user confirms. Cancel sends nothing, closes the dialog, returns focus to the button and clears the key. On confirm, one request is sent; the result is a new URL (reissue) or "Registration deleted" (revoke).
- **U5. Key lifetime.** After every action — success, any error, network failure or a cancelled confirm — the key field is empty and no component state holds the key. Tests check this by rendering, acting and then searching the DOM and the stringified fetch-stub history after the request. The key must appear only in that one request body. Tests also spy on `Storage.prototype.setItem`, `document.cookie` and `console.*`, and none of them may receive the key.
- **U6. URL lifetime.** The `mcpUrl` is kept only in component state. It's never written to storage, the console or `history`/`location`. The next action's result replaces it.
- **U7. Copy.** **Copy** calls `navigator.clipboard.writeText(mcpUrl)` and shows "Copied" for 2 s. If the clipboard API is missing or rejects, the UI selects the URL text in the field and shows "Press Ctrl+C / ⌘C to copy". The URL isn't written anywhere else.
- **U8. Input before sending.** The key is trimmed. An empty key, or one that doesn't match the API's rule (1–1024 characters of `!`–`~`, P7), isn't sent. The field shows an inline error, and the key is still cleared afterwards. The API stays the authority, and the UI never adds rules beyond P7.
- **U9. Error mapping.** Every `code` in the portal-api error table has a text in both languages, and a test proves each one renders for its status. Responses without an `error.code` (a JSON-RPC 403 from the transport, an HTML 502 from a proxy, an empty body) fall back to their status. A rejected `fetch` shows the network text. `Retry-After: 30` on a 429 shows the wait. No test lets a response body, status text or exception message reach the DOM.
- **U10. One request at a time.** While a request is in flight, all four buttons are disabled, so double-clicking sends one request. A response that arrives after the component unmounts is ignored without a warning.
- **U11. Language.** `navigator.language = "es-AR"` renders Spanish and `"en-US"` or `"fr"` renders English. The toggle switches every string, including the confirm dialogs and the text of the current result, and sets `<html lang>`. The two string tables have the same keys, which the type system enforces and a test asserts. Nothing about the language is stored.
- **U12. CSP (http-transport change).** Every response from `staticUi` (files and the SPA fallback) carries exactly:

  ```
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  ```

  `/mcp`, `/api/*`, `/healthz`, `/readyz` and the 404s for reserved paths don't carry it. All H12 headers still apply. This is tested in `tests/http/portal-mounts.test.ts` with a fixture UI directory.

- **U13. The build fits the CSP.** `npm run ui:build` writes `portal-ui/dist/` with an `index.html` that has no inline `<script>` body, no `<style>` element, no `style=` attribute, no `on*=` attribute and no absolute `http(s):` URL. Its JS and CSS assets contain no `http://` or `https://` URLs except the XML namespace URIs React DOM carries (XHTML, SVG, MathML, XLink and the XML namespace) and its error-message base `https://react.dev/errors/<n>`, matched exactly, and no `eval` or `new Function`. None of these are fetched; they are strings in the bundle. A check script, `npm --prefix portal-ui run check:build`, enforces this, and `ui:test` runs it after building.
- **U14. Accessibility.**
  - Every input has a visible `<label>`.
  - Buttons are real `<button>`s.
  - The result region is `aria-live="polite"`, and errors use `role="alert"`.
  - The dialogs trap focus natively and close on Escape (which counts as cancel, U4).
  - Everything works with the keyboard alone.
  - Text contrast is at least 4.5:1, checked by hand once.
  - Tests use Testing Library's role and label queries only, with no test ids.
- **U15. Served by the image.** The Dockerfile builds `portal-ui` in its own stage, copies `portal-ui/dist` to `/app/portal-ui`, and sets `ENV PORTAL_UI_DIR=/app/portal-ui`. On the compose stack, `GET /` returns the page with the U12 CSP, `/api` works from it, and `/mcp/<token>` is unchanged.
- **U16. Theme toggle.** _(Decided 2026-11-27.)_ The page starts in the system's color scheme (`prefers-color-scheme`) and follows changes to it. A toggle button in the header switches between light and dark for the current visit only. Like the language toggle, it names the theme it switches to: "Dark theme" / "Tema oscuro" while the page is light, "Light theme" / "Tema claro" while it is dark. It has no `aria-pressed`, because the label carries the state. It sets `data-theme` on `<html>`, and the stylesheet maps that to `color-scheme`, so every color still comes from CSS system colors. Nothing about the theme is stored, and no inline style is used.

## Change from SPEC-exposure (X16): portal notice

When the server sets `PORTAL_NOTICE` (SPEC-exposure X15), the page shows a fixed notice above the header, in the current language, as `<p role="note">` with the warning colors. Without the server's meta tag, or with a value the page doesn't know, it renders exactly as before. The texts and tests are specified in [`SPEC-exposure.md`](SPEC-exposure.md) X16.

## Amendment 1: visual design and layout (U17–U22)

Status: **approved 2026-11-27; done 2026-11-27**. Plan (done, archived): [`tasks/archive/portal-ui-amendment-1-plan.md`](tasks/archive/portal-ui-amendment-1-plan.md). Asked for by the user after the module closed: the page looks plain and unbranded, and its layout has no hierarchy. Decided with the user: a clean product UI (not xBit/DCM branding), the system font stack kept, and one screen, better grouped. **Behavior doesn't change.** U1–U16 still hold exactly, and this amendment changes only markup structure, styles and a few new strings.

### What it looks like

One centered column, at most 40rem wide, on a soft background. From top to bottom:

1. **Header bar:** the wordmark "xBit MCP portal" and the one-line intro on the left. The language and theme toggles sit on the right, as quiet secondary buttons.
2. **Key card** (heading "Connect" / "Conectar"):
   - The key field, with show/hide as a small button inside the field's row.
   - Helper text: "Every action checks your key with DCM. Registering stores it encrypted on the server; this page never keeps it."
   - The primary button **Get my MCP URL / Update key**, full width.
3. **Manage** (heading "Manage your registration" / "Gestionar tu registro"): **Check status** and **Get a new URL**, as secondary buttons side by side.
4. **Danger zone** (heading "Danger zone" / "Zona de peligro"): one line of explanation and **Delete registration** in the danger style. A divider and a danger-tinted border set it apart.
5. **Result card**, below, only when there's a result:
   - **Success** (`created`, `reissued`, `updated`, `revoked`, `status`): an accent-tinted card.
     - The URL is shown in a monospace read-only field, with **Copy** as a primary button.
     - The once-only warning is an amber callout.
     - Status timestamps are a two-column list, with labels muted and values in full text color.
   - **Error:** a danger-tinted card with `role="alert"`, as now.

Sections 2–4 stay inside one `<form>`, so the single key field still serves every action. Each section is a `<section>` with an `<h2>`, so it's a named region. Below 480px wide, buttons stack at full width.

### Acceptance

- **U17. Layout and hierarchy.**
  - The page has the header, then three named regions: "Connect", "Manage your registration" and "Danger zone". The result card comes after them.
  - The primary action is the only primary-style button in the form. Delete is the only danger-style button.
  - Tab order: language toggle, theme toggle, key field, show/hide, Get my MCP URL, Check status, Get a new URL, Delete, then the result's controls.
  - Tested with role queries (`region`, `heading`). The test checks the button variants through a `data-variant` attribute, not class names.
- **U18. Design tokens.**
  - All colors come from CSS custom properties, defined once in a single `:root` block in `styles.css`. Each color token holds both themes as `light-dark(<light>, <dark>)` _(decided 2026-11-27, replacing two per-theme blocks)_.
    - `:root` has `color-scheme: light dark`, so the system theme decides by default. U16's `[data-theme="light"]` and `[data-theme="dark"]` rules set `color-scheme`, and every token follows. That keeps U16 with no duplicated dark values.
    - The production build (Vite's Lightning CSS) compiles each `light-dark()` into a custom-property switch. The switch is set by the `prefers-color-scheme: dark` media query and by U16's `[data-theme]` rules, which come later and are more specific. So both themes and the toggle also work in browsers without `light-dark()`. The source stays `light-dark()`, which is what `tokens.test.ts` checks _(found at D4, 2026-11-27)_.
    - The color tokens are `--bg`, `--surface`, `--text`, `--muted`, `--border`, `--control`, `--accent`, `--on-accent`, `--accent-soft`, `--danger`, `--danger-soft`, `--warn-text`, `--warn-bg`, `--focus` and `--backdrop`. `--backdrop` is the dialog backdrop; it's decorative, and no text sits on it.
  - Spacing, radii and font sizes are tokens too.
  - A test fails if `styles.css` has a color literal (`#…`, `rgb(`, `hsl(`, or a named color other than `transparent` and `currentColor`) outside the token block.
- **U19. Contrast is checked by a test.** The test reads the token block from `styles.css`, splits each `light-dark()` pair, and computes WCAG contrast in both themes:
  - At least 4.5:1 for every background that text sits on:
    - `text` and `muted` on `surface`, `bg` and `accent-soft`;
    - `text` on `danger-soft`;
    - `on-accent` on `accent`;
    - `accent` on `surface` and `accent-soft`;
    - `danger` on `surface` and `danger-soft`;
    - `warn-text` on `warn-bg`.
  - At least 3:1 for `control` (input and button borders) on `surface` and `bg`, and for `focus` on `surface`, `bg`, `accent-soft` and `danger-soft`.
  - This replaces U14's one-time contrast check by hand.
  - The values, which all pass (worst ratio over each token's pairings, light / dark):

    | Token         | Light                  | Dark               | Worst ratio (light / dark) |
    | ------------- | ---------------------- | ------------------ | -------------------------- |
    | `bg`          | `#f3f5f8`              | `#0e131a`          | —                          |
    | `surface`     | `#ffffff`              | `#161d26`          | —                          |
    | `text`        | `#1a2230`              | `#e6ebf2`          | 13.9 / 12.7                |
    | `muted`       | `#4b5563`              | `#a6b0bd`          | 6.6 / 6.9                  |
    | `border`      | `#d5dae1`              | `#2b3542`          | decorative only            |
    | `control`     | `#7c8694`              | `#6f7b8b`          | 3.4 / 3.9                  |
    | `accent`      | `#1d5bbf`              | `#79aefc`          | 5.5 / 6.7                  |
    | `on-accent`   | `#ffffff`              | `#0b1424`          | 6.4 / 8.1                  |
    | `accent-soft` | `#e8f0fc`              | `#17263d`          | —                          |
    | `danger`      | `#b42318`              | `#ff8f86`          | 5.8 / 7.0                  |
    | `danger-soft` | `#fdeceb`              | `#3a1b1b`          | —                          |
    | `warn-text`   | `#7a4500`              | `#ffd69c`          | 7.2 / 10.8 on `warn-bg`    |
    | `warn-bg`     | `#fff4e0`              | `#33260f`          | —                          |
    | `focus`       | `#1d5bbf`              | `#79aefc`          | 5.5 / 6.7                  |
    | `backdrop`    | `rgb(16 24 40 / 0.45)` | `rgb(0 0 0 / 0.6)` | decorative only            |

- **U20. Components.**
  - **Buttons** come in three variants (primary, secondary, danger), all at least 40px tall. Disabled buttons are dimmed and keep their label.
  - **Focus:** every focusable element shows a 3px `--focus` ring with an offset, on `:focus-visible`.
  - **Busy:** the pressed button shows a small CSS spinner next to its label (`aria-hidden`). The spinner doesn't animate under `prefers-reduced-motion: reduce`. The `role="status"` "Working…" line stays, as visually hidden text.
  - **Icons:** only inline SVG in JSX, `aria-hidden`, with no `style` attribute (check, warning and alert icons in the result card). No image files and no icon font.
- **U21. Nothing else changes.**
  - All U1–U16 tests pass. The only edits allowed in existing tests are ones that follow from U17's structure: the tab order and region-scoped queries.
  - The U12 CSP is unchanged, and `check:build` passes.
  - No new dependency, no web font, no inline `style`, no `dangerouslySetInnerHTML`.
  - Both string tables gain the new strings, which `tsc` and the tables test enforce.
- **U22. Visual review by hand.** The user reviews the page against this section on the compose stack:
  - Chromium and Firefox;
  - light and dark;
  - English and Spanish;
  - at 360px and at desktop width;
  - with a status result, a URL result and an error showing.

### New strings

| Key              | English                                                                                                         | Spanish                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `connectHeading` | Connect                                                                                                         | Conectar                                                                                                                |
| `keyHelp`        | Every action checks your key with DCM. Registering stores it encrypted on the server; this page never keeps it. | Cada acción verifica tu clave con DCM. Al registrarte, se guarda cifrada en el servidor; esta página nunca la conserva. |
| `manageHeading`  | Manage your registration                                                                                        | Gestionar tu registro                                                                                                   |
| `dangerHeading`  | Danger zone                                                                                                     | Zona de peligro                                                                                                         |
| `dangerText`     | Deleting stops your URL at once and removes your stored key.                                                    | Al eliminarlo, tu URL deja de funcionar de inmediato y se borra la clave guardada.                                      |

### Files

`portal-ui/src/styles.css` (rewritten around the tokens), `App.tsx`, `KeyForm.tsx`, `ResultPanel.tsx`, `CopyField.tsx`, `ConfirmDialog.tsx` (styles and variants only), `i18n/{messages,en,es}.ts`, plus new tests `tests/layout.test.tsx` (U17, U20) and `tests/tokens.test.ts` (U18, U19). `a11y.test.tsx` gets the new tab order.

## Design

### API client (`src/api.ts`)

```ts
type Action = "register" | "status" | "reissue" | "revoke";
type ApiResult =
  | { ok: true; body: RegistrationResult } // parsed and checked, unknown fields dropped
  | { ok: false; error: UiErrorCode; retryAfterSec?: number };

export async function callApi(
  action: Action,
  apiKey: string,
  fetchFn = fetch,
): Promise<ApiResult>;
```

- It's the only module that calls `fetch`. It maps each action to its path, never throws, and returns a `UiErrorCode`: the API's codes plus `blocked`, `server_error`, `network` and `unexpected_response`.
- Success bodies are checked with small hand-written type guards (no zod in the bundle). A 2xx body that doesn't match the contract for its action becomes `unexpected_response`.
- `apiKey` is a parameter, used only to build the body string, and never stored by the module.

### Components (`src/`)

```
main.tsx            → createRoot; the only file with side effects
App.tsx             → language state, the last result, the busy flag, the confirm flow
KeyForm.tsx         → key field (controlled), show/hide, four buttons; calls onAction(action, key)
ConfirmDialog.tsx   → <dialog> for reissue and revoke
ResultPanel.tsx     → renders ApiResult; holds the Copy button
CopyField.tsx       → read-only URL input + clipboard with fallback (U7)
i18n/en.ts, es.ts   → string tables; es satisfies typeof en
i18n/index.ts       → pickLanguage(navigator.language), t(lang, key, vars?), formatDate(lang, iso)
api.ts              → callApi, type guards, error mapping (U9)
validate.ts         → isPlausibleKey (U8)
styles.css          → the only stylesheet; imported by main.tsx, emitted as a file
```

`KeyForm` owns the key in state. It calls `onAction(action, key)` and then clears its state in a `finally` once the returned promise settles. `App` never keeps the key past that call. For reissue and revoke, `App` holds the key in one ref while the dialog is open, and clears the ref when the dialog closes, whichever way it closes.

### Dev server

`vite` on port 5173 proxies `/api` to `npm run dev:http` (the address comes from `PORTAL_DEV_API`, default `http://127.0.0.1:3000`). The proxy rewrites `Host` and `Origin` to that `PUBLIC_BASE_URL`, so the transport's H7 check passes in development without any change to the transport. This is dev only; production is same-origin.

### Changes outside `portal-ui/`

- `src/http/static-ui.ts`: set the U12 header in `skipReserved` (before `express.static`) and in `spaFallback`. The value is a constant exported for tests.
- `tests/http/portal-mounts.test.ts`: U12 cases.
- `SPEC-http-transport.md`: H16 gains a sentence on the CSP, and the Project Structure note for `static-ui.ts` is updated.
- `Dockerfile` and `.dockerignore`: a `ui-build` stage. `.dockerignore` allows `portal-ui/` except its `node_modules` and `dist`.
- `package.json` (root): `ui:install`, `ui:dev`, `ui:build`, `ui:test` (each runs `npm --prefix portal-ui …`). The root `npm test` doesn't run UI tests.
- `README.md`: a "Portal" section covering what users do, `npm run ui:dev`, the build, and `PORTAL_UI_DIR` in the image.
- `CAPABILITIES.md`: link this spec.

## Commands

```
Install:          npm run ui:install            (npm --prefix portal-ui ci)
Dev:              npm run dev:http  &  npm run ui:dev   (Vite on :5173, /api proxied)
Typecheck:        npm --prefix portal-ui run typecheck
Unit tests:       npm --prefix portal-ui test
Coverage:         npm --prefix portal-ui test -- --coverage
Build + check:    npm run ui:build && npm --prefix portal-ui run check:build
All UI checks:    npm run ui:test               (typecheck, tests with coverage, build, check:build)
Server side:      npm run typecheck && npm test  (U12 lives here)
Image:            docker compose -f deploy/compose.yaml up --build
Format:           npx prettier --write .
```

## Project Structure

```
portal-ui/
  package.json, package-lock.json, tsconfig.json, vite.config.ts, vitest.config.ts
  index.html                 → static shell: <noscript>, root div, one module script
  src/                       → see "Components"
  scripts/check-build.mjs    → U13
  tests/
    setup.ts                 → jsdom, Testing Library cleanup, the fetch stub, storage/console spies
    api.test.ts              → U9 (each status/body shape), type guards
    register.test.tsx        → U1, U2, U8, U10
    status.test.tsx          → U3
    confirm.test.tsx         → U4
    key-lifetime.test.tsx    → U5, U6 (every action × every outcome)
    copy.test.tsx            → U7
    i18n.test.tsx            → U11
    a11y.test.tsx            → U14 (roles, labels, keyboard flow)
```

## Code Style

The repository's conventions apply: Prettier, kebab-case for non-component files and PascalCase for component files, no `any`, injected dependencies (`fetchFn`, `clipboard`), fixed strings from the i18n tables, and secrets passed as arguments and never stored.

```tsx
// src/KeyForm.tsx (excerpt)
export function KeyForm({ lang, busy, onAction }: KeyFormProps) {
  const [key, setKey] = useState("");
  const [invalid, setInvalid] = useState(false);

  async function run(action: Action) {
    const trimmed = key.trim();
    try {
      if (!isPlausibleKey(trimmed)) return setInvalid(true);
      setInvalid(false);
      await onAction(action, trimmed);
    } finally {
      setKey(""); // U5: whatever happened
    }
  }
  // …labelled <input type="password" autoComplete="off" spellCheck={false}> and four <button type="button">
}
```

The buttons are `type="button"` and the form's `onSubmit` calls `preventDefault()`, so a submit never navigates.

## Testing Strategy

- **Vitest with jsdom and Testing Library** in `portal-ui/tests/`. `fetch` is an injected stub that records calls and answers per test. The clipboard is injected too. User actions go through `@testing-library/user-event`.
- **Key and URL lifetime (U5, U6)** is a table test: each action × each outcome (success, every error code, a body without a code, a network failure, a cancelled confirm). After each, it checks that the key text appears nowhere in `document.body.innerHTML`, the storage spies, `document.cookie` or the console spies, and that it appears only in that one request body in the fetch history.
- **Server side (U12)** stays in the root suite and uses a fixture directory, so `npm test` doesn't depend on a UI build.
- **Build check (U13)** is a script, not a unit test, so it runs against the real Vite output.
- **Coverage:** at least 90% of lines in `portal-ui/src/**`, excluding `main.tsx`. `src/http/**` stays at 90% or more.
- **Tests are named by id** (`U4 …`).

## Boundaries

- **Always:**
  - Clear the key after every action, whatever the outcome.
  - Show errors only through the i18n tables.
  - Keep both string tables complete.
  - Run `npm run ui:test` before calling a UI task done, plus `npm run typecheck && npm test` when the task touches `src/http/`.
- **Ask first:**
  - Any new runtime or dev dependency beyond assumptions 2 and 9.
  - Loosening the CSP.
  - Any persistence (storage, cookies, service worker).
  - A second page or a router.
  - Changes to the portal-api contract, or using a field the contract doesn't define.
  - Changes to http-transport beyond U12.
- **Never:**
  - Store or log the key or the `mcpUrl`.
  - Put the key anywhere but the JSON request body: not in a URL, a header or a cookie.
  - Render a response body, status text or exception message.
  - Load anything from another origin.
  - Use inline scripts or styles, or `dangerouslySetInnerHTML`.
  - Call any endpoint besides the four `/api/v1/registration*` paths.

## Success Criteria

1. `npm run ui:test` passes: typecheck, tests with at least 90% line coverage, build, and `check:build`.
2. `npm run typecheck && npm test -- --coverage` passes at the root, with the U12 tests, and `src/http/**` stays at 90% or more. `npm run test:integration` and `npm run build` pass. Prettier is clean.
3. U1–U15 each have at least one passing test or check named with its id. U14 contrast and U15 are checked by hand.
4. The http-transport, portal-api and stdio suites pass unchanged, except for the new U12 cases.
5. **Manual smoke** on the compose stack, using that day's DCM sandbox key, in Firefox and Chromium:
   - Register, copy the URL and use it from Claude Code (`xbit_whoami`).
   - Reload: the URL is gone, and the key field is empty.
   - Update the key: the same URL still works.
   - Check status: the timestamps show, and `lastUsedAt` is set.
   - Get a new URL: the old one gets 404.
   - Delete the registration: the URL gets 404.
   - A wrong key shows the rejected text, in both languages.
   - DevTools shows the U12 CSP on `/` and no CSP violations in the console.
   - DevTools Application tab: local storage, session storage and cookies are empty.
6. The README documents the portal for users and for running and building it.
7. **Amendment 1 (U17–U22):** `npm run ui:test` passes with the new tests, and the user accepts the visual review (U22).

## Resolved Questions

1. **Password managers:** the key field stays `type="password"` with `autocomplete="off"`. Hiding the key on screen matters more, and if a browser offers to save it, that's the user's choice (approved with the spec, 2026-11-26).
2. **Product name:** the page title and header say **"xBit MCP portal"**, with a capital B, in both languages (2026-11-26).
3. **Amendment 1, accent color:** keep the proposed blue (`#1d5bbf` light, `#79aefc` dark) (2026-11-27).
4. **Amendment 1, logo mark:** none. The header shows the text wordmark only (2026-11-27).

## Open Questions

None.
