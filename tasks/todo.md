# Tasks: portal-ui Amendment 1 (visual design and layout)

Spec: [`SPEC-portal-ui.md`](../SPEC-portal-ui.md) "Amendment 1" · Plan: [`plan.md`](plan.md) · Map: [`CAPABILITIES.md`](../CAPABILITIES.md)

**Standard verify for every task:** `npm run ui:test` (typecheck, the tests with coverage, the build and `check:build`). All 253 existing tests must keep passing. Any edit to an existing test is listed in the task result, with the reason. Tests are named with the spec's ids (`U17: …`).

---

- [x] **Task D1: Tokens and the contrast test (U18, U19)** (S)
  - **Result (2026-11-27):**
    - **Tokens:** one `:root` block with 15 color tokens as `light-dark()`. The approved light-dark decision is now in U18.
    - **New `--backdrop` token** for the dialog backdrop (`rgb(… / alpha)` in each theme). It's decorative, so it isn't in the contrast table.
    - **Spacing, radius, font-size and monospace-stack tokens** were added, but aren't used much until D3.
    - **System colors replaced:** every one in the old rules (`Canvas`, `CanvasText`, `ButtonFace`, `Highlight`) is now a token. The layout is unchanged.
    - **Fix: Vitest returned an empty string for `styles.css?raw`.** Vitest empties CSS modules by default. `vitest.config.ts` now has `css: { include: [/styles\.css/] }`, so no `readFileSync` fallback was needed.
    - **U19 pairings widened** to every background that text or a control sits on: muted labels on the success tint, and focus rings on both tints. The spec's ratio table is corrected to the real worst cases, all passing: muted 6.6, control 3.4 (on `bg`), focus 5.5.
    - **`tests/tokens.test.ts`, 43 tests:** the token set, the contrast pairings in both themes, the WCAG reference values (21:1, and `#767676` at 4.54:1), and a literal scan with a self-test for each kind of literal.
    - **Mutation checks:** `--muted` light set to `#9aa3ae` fails 3 contrast tests; adding `color: #333` fails the literal check.
    - `ui:test` passes (296 tests).
  - Description:
    - Rewrite the top of `styles.css`:
      - One `:root` block with the 14 color tokens as `light-dark(light, dark)`, using the U19 values.
      - Spacing, radius and type tokens.
      - `color-scheme: light dark`, with U16's `[data-theme]` rules kept.
    - Replace every system color and literal below the block with a token. The layout doesn't change yet.
    - `tests/tokens.test.ts` imports `../src/styles.css?raw` and:
      - parses the token block;
      - checks every U19 pairing in both themes (≥ 4.5:1 for text, ≥ 3:1 for `control` and `focus` on `surface` and `bg`);
      - fails on a color literal outside the block (U18).
  - Acceptance:
    - The test passes with the approved values.
    - Mutation checks: changing `--muted` light to `#9aa3ae` fails the contrast check, and adding `color: #333` to a rule fails the literal check.
  - Verify: `npm --prefix portal-ui test -- tests/tokens.test.ts`, then the standard verify
  - Files: `portal-ui/src/styles.css`, `portal-ui/tests/tokens.test.ts`
  - Depends on: none

- [x] **Task D2: Strings and structure (U17)** (M)
  - **Result (2026-11-27):**
    - **Strings:** the 5 new strings are in both tables, with the spec's wording.
    - **`KeyForm`:** three `<section aria-labelledby>` regions with `<h2>` inside the one form. A small `button(action, variant)` helper replaces the old `ACTIONS` loop.
    - **Key field description:** `aria-describedby` is `"<invalid-id> <help-id>"` when the inline error shows, and `"<help-id>"` otherwise.
    - **Header:** an `app-header` bar, with the wordmark and intro in `.brand` and the toggles marked `data-variant="quiet"`.
    - **Result:** wrapped in `.result-card[data-tone=success|error]`, inside the existing `aria-live` region.
    - **Basic card and header CSS** using tokens only, so the structure is readable before D3. The `tokens.test.ts` literal check passes.
    - **One existing test edited:** in `register.test.tsx` (U8), the `aria-describedby` assertion now checks that the error's id comes first, because the help text's id follows it. No other test changed, and the U17 tab order equals the old one.
    - **`tests/layout.test.tsx`, 11 tests:**
      - the regions in order, with headings (en and es) and their buttons;
      - the button variants, and quiet toggles;
      - the header before the form;
      - the tab order;
      - the help text as the key field's description (en and es), and the error then help when invalid;
      - the result card tones, and the card placed after the form.
    - **Mutation checks:** a primary Check status fails 1 test, and Delete moved into Manage fails 1 test.
    - `ui:test` passes (307 tests).
  - Description:
    - Add the five new strings to `messages.ts`, `en.ts` and `es.ts` (`connectHeading`, `keyHelp`, `manageHeading`, `dangerHeading`, `dangerText`).
    - `KeyForm` renders:
      - the "Connect" section: the field row with show/hide, the help text linked by `aria-describedby` (together with the inline error when it shows), and the primary button;
      - the "Manage your registration" section: Check status and Get a new URL;
      - the "Danger zone" section: the text and Delete.
      - Each section is a `<section aria-labelledby>` with an `<h2>`.
    - Buttons get `data-variant`. The header becomes a bar (wordmark plus intro, then the two toggles as `quiet`).
    - `ResultPanel` gets a card wrapper with `data-tone="success" | "error"`.
  - Acceptance (**U17**), in `tests/layout.test.tsx`:
    - There are three named regions in order, with the right buttons in each.
    - Exactly one primary button in the form (Get my MCP URL) and exactly one danger button (Delete).
    - The tab order is as in U17.
    - The help text is in the key field's accessible description, in both languages.
    - The full suite still passes.
  - Verify: `npm --prefix portal-ui test -- tests/layout.test.tsx`, then the standard verify
  - Files: `portal-ui/src/{App,KeyForm,ResultPanel}.tsx`, `portal-ui/src/i18n/{messages,en,es}.ts`, `portal-ui/tests/layout.test.tsx`, and `portal-ui/tests/register.test.tsx` only if the help text changes the `aria-describedby` assertion
  - Depends on: none (done after D1)

- [ ] **Task D3: Component styles (U20)** (M)
  - Description:
    - **Styles:**
      - button variants at least 40px tall, with dimmed disabled states;
      - a `:focus-visible` ring using `--focus`;
      - the input and the show/hide button inside one field row;
      - the result card tones;
      - the URL field in a monospace font, with Copy as `primary`;
      - the warning as an amber callout;
      - the status list as a two-column grid;
      - the dialog using the tokens, with a danger confirm button for revoke;
      - the danger-zone border;
      - buttons stacking at full width below 480px.
    - **Spinner:** an `aria-hidden` span on the busy button, animated, and still under `prefers-reduced-motion: reduce`.
    - **`.sr-only`** for the "Working…" status.
    - **`Icon.tsx`:** check, warning and alert icons in the result card.
  - Acceptance (**U20**):
    - Only the busy button has the spinner, and it's `aria-hidden`.
    - "Working…" is still found by `getByRole("status")`.
    - Every `<svg>` is `aria-hidden` and has no `style`.
    - After every flow in `layout.test.tsx`, no element in the document has a `style` attribute.
    - The full suite and `check:build` pass.
  - Verify: the standard verify
  - Files: `portal-ui/src/styles.css`, `portal-ui/src/{Icon,KeyForm,ResultPanel,CopyField,ConfirmDialog}.tsx`, `portal-ui/tests/layout.test.tsx`
  - Depends on: D1, D2

### Checkpoint V

- [ ] The user looks at `ui:dev` against the compose stack (see the archived Checkpoint B notes), in both themes, both languages, and at phone and desktop width. Feedback is applied before D4.

- [ ] **Task D4: Image, visual review and close (U21, U22)** (S)
  - Description:
    - Rebuild the compose stack, and check that `GET /` still has the U12 CSP and that the page loads with no CSP violations.
    - The user runs U22.
    - Update the README's Portal section only if what it says is no longer true.
    - Close: mark the amendment done in the spec and `CAPABILITIES.md`, and archive this plan and task list as `tasks/archive/portal-ui-amendment-1-*.md`.
  - Acceptance: U22 is accepted by the user, and Success Criterion 7 is met.
  - Verify: `npm run ui:test`; `docker compose -f deploy/compose.yaml up -d --build --wait`; `curl -sI /` for the header
  - Files: `SPEC-portal-ui.md`, `CAPABILITIES.md`, `tasks/*`, optionally `README.md`
  - Depends on: D3, Checkpoint V
