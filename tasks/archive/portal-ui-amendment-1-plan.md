# Implementation Plan: portal-ui Amendment 1 (visual design and layout)

Spec: [`SPEC-portal-ui.md`](../../SPEC-portal-ui.md), section "Amendment 1" (U17–U22), approved and done 2026-11-27. Module map: [`CAPABILITIES.md`](../../CAPABILITIES.md). Task checklist: [`portal-ui-amendment-1-todo.md`](portal-ui-amendment-1-todo.md). The original portal-ui plan and the other modules' plans are in this folder too.

## Overview

Restyle `portal-ui/` and regroup its markup. Behavior stays exactly as it is (U21): the 253 existing tests are the safety net, and they run after every task. The work goes from the inside out:

1. the color tokens and the contrast test, so every later style uses tokens that are already proven;
2. the structure (regions, headings, button variants);
3. the component styles;
4. the image and the user's visual review.

## Architecture Decisions

- **One token block, using `light-dark()`.**
  - Each color token is defined once, as `--text: light-dark(#1a2230, #e6ebf2)`, on `:root`.
  - `:root` keeps `color-scheme: light dark`, and U16's `[data-theme]` rules keep setting `color-scheme: light` or `dark`. So the system theme and the toggle both work with no duplicated dark block.
  - This is a small change from U18's wording, which describes two blocks; the behavior is the same. **Flagged for review.**
  - Browser support is Chromium 123+, Firefox 120+ and Safari 17.5+. An older browser drops the colors and falls back to the browser defaults, so the text stays readable.
  - Spacing, radius and type-scale tokens are plain custom properties.
- **The contrast test reads the real stylesheet.**
  - `tests/tokens.test.ts` imports `../src/styles.css?raw` (typed by `vite/client`, so no `@types/node`).
  - It parses the `light-dark()` pairs and checks the U19 table in both themes.
  - It also scans the rest of the file for color literals (U18).
- **Variants are a `data-variant` attribute** (`primary`, `secondary`, `danger`, `quiet`) on `<button>`. CSS styles it, and tests read it without depending on class names.
- **One `<form>` still wraps the three sections**, so `KeyForm` keeps owning the key exactly as now. Only its JSX and the CSS change. `App`, `api.ts` and the confirm flow are untouched apart from markup.
- **Icons are tiny inline SVG components** (`Icon.tsx`) with `aria-hidden` and `focusable="false"`, sized and colored by CSS through `currentColor`. They have no `style` attributes, and `check:build` still passes.
- **A visually hidden class** (`.sr-only`, the standard clip pattern) keeps the "Working…" `role="status"` text for screen readers, while the spinner shows busy on screen.

## Dependency Graph

```
D1 tokens + contrast test ──┬─ D3 component styles ─┬─ D4 image + visual review
D2 strings + structure  ────┘                       │
                            (D1 and D2 are independent; done in order D1, D2)
```

## Risks

| Risk                                                                                       | Impact | Mitigation                                                                                                                                   |
| ------------------------------------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `?raw` CSS import doesn't work under Vitest or `tsc`                                       | Low    | D1 does it first. The fallback is a tiny Vite plugin-free `readFileSync` in a `.mjs` helper, as `check:build` does.                          |
| A token pairing fails contrast once real backgrounds are used (for example, a tinted card) | Medium | Every background a text color sits on must be in the U19 table, and the test fails on a pairing that isn't listed.                           |
| Restructuring the markup breaks existing role queries                                      | Medium | U17's tab order equals today's, and the button names don't change. D2 runs the full suite, and any edited test is listed in the task result. |
| The CSP blocks something new (SVG `style=`, an inline style from a component)              | Low    | `check:build`, a test that scans the DOM for `style` attributes, and the U22 review in a real browser under the real header.                 |

## Checkpoints

- **After D2:** the full suite passes with the new structure, and the layout test passes.
- **After D3, Checkpoint V:** the user looks at the dev server (`ui:dev` against the compose stack, as at Checkpoint B), in both themes and at phone width, before the image is rebuilt.
- **Complete:** U22 is accepted by the user, and Success Criterion 7 is met.
