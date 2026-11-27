import { describe, expect, test } from "vitest";
import css from "../src/styles.css?raw";

// U18, U19: the real stylesheet, read as text.

type Theme = "light" | "dark";

/** The `:root { … }` block that defines the color tokens. */
function tokenBlock(source: string): { block: string; rest: string } {
  const match = /:root\s*\{[^}]*--bg:[^}]*\}/.exec(source);
  if (!match) throw new Error("no token block in styles.css");
  return {
    block: match[0],
    rest:
      source.slice(0, match.index) +
      source.slice(match.index + match[0].length),
  };
}

function colorTokens(source: string): Map<string, Record<Theme, string>> {
  const tokens = new Map<string, Record<Theme, string>>();
  const re = /--([a-z-]+):\s*light-dark\(\s*([^,]+?)\s*,\s*([^;]+?)\s*\);/g;
  for (const [, name = "", light = "", dark = ""] of tokenBlock(
    source,
  ).block.matchAll(re)) {
    tokens.set(name, { light, dark });
  }
  return tokens;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m?.[1]) throw new Error(`not a #rrggbb color: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1]!.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

const COLOR_TOKENS = [
  "bg",
  "surface",
  "text",
  "muted",
  "border",
  "control",
  "accent",
  "on-accent",
  "accent-soft",
  "danger",
  "danger-soft",
  "warn-text",
  "warn-bg",
  "focus",
  "backdrop",
];

/** [foreground, background, minimum ratio] — every background text or a control sits on. */
const PAIRS: [string, string, number][] = [
  ...["surface", "bg", "accent-soft"].flatMap(
    (bg): [string, string, number][] => [
      ["text", bg, 4.5],
      ["muted", bg, 4.5],
    ],
  ),
  ["text", "danger-soft", 4.5],
  ["on-accent", "accent", 4.5],
  ["accent", "surface", 4.5],
  ["accent", "accent-soft", 4.5],
  ["danger", "surface", 4.5],
  ["danger", "danger-soft", 4.5],
  ["warn-text", "warn-bg", 4.5],
  ["control", "surface", 3],
  ["control", "bg", 3],
  ...["surface", "bg", "accent-soft", "danger-soft"].map(
    (bg): [string, string, number] => ["focus", bg, 3],
  ),
];

describe("U18: design tokens", () => {
  test("every color token is defined once, with a light and a dark value", () => {
    const tokens = colorTokens(css);
    expect([...tokens.keys()].sort()).toEqual([...COLOR_TOKENS].sort());
    const { block } = tokenBlock(css);
    for (const name of COLOR_TOKENS) {
      expect(block.split(`--${name}:`).length - 1, name).toBe(1);
    }
  });

  test("no color is written outside the token block", () => {
    expect(colorLiterals(css)).toEqual([]);
  });

  test("the literal check catches each kind of literal", () => {
    for (const rule of [
      "p { color: #333; }",
      "p { background: rgb(0 0 0); }",
      "p { border-color: hsl(0 0% 0%); }",
      "p { border: 1px solid CanvasText; }",
      "p { outline: 2px dashed red; }",
    ]) {
      expect(colorLiterals(css + "\n" + rule), rule).not.toEqual([]);
    }
    expect(
      colorLiterals(
        css + "\np { border: 1px solid transparent; color: currentColor; }",
      ),
    ).toEqual([]);
  });

  test("U16's theme rules set color-scheme, which every token follows", () => {
    expect(tokenBlock(css).block).toMatch(/color-scheme:\s*light dark;/);
    expect(css).toMatch(
      /:root\[data-theme="light"\]\s*\{\s*color-scheme:\s*light;\s*\}/,
    );
    expect(css).toMatch(
      /:root\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark;\s*\}/,
    );
  });
});

describe("U19: contrast", () => {
  const tokens = colorTokens(css);
  test.each(
    (["light", "dark"] as const).flatMap((theme) =>
      PAIRS.map(([fg, bg, min]) => [theme, fg, bg, min] as const),
    ),
  )("%s: %s on %s ≥ %d:1", (theme, fg, bg, min) => {
    const ratio = contrast(tokens.get(fg)![theme], tokens.get(bg)![theme]);
    expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(min);
  });

  test("the ratio math matches WCAG's reference values", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });
});

/** Every color literal outside the token block, as "selector-ish: value". */
function colorLiterals(source: string): string[] {
  const rest = tokenBlock(source).rest.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  for (const m of rest.matchAll(
    /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi,
  )) {
    found.push(m[0]);
  }
  // Named colors: any bare word left in a color-bearing declaration.
  const COLOR_PROPS =
    /^(?:color|background(?:-color)?|border(?:-[a-z]+)*|outline(?:-color)?|fill|stroke|box-shadow|text-decoration(?:-color)?|caret-color|accent-color|column-rule(?:-color)?)$/;
  const OK = new Set([
    "transparent",
    "currentcolor",
    "inherit",
    "initial",
    "unset",
    "none",
    "solid",
    "dashed",
    "dotted",
    "double",
    "inset",
    "auto",
    "thin",
    "medium",
    "thick",
  ]);
  for (const [, prop = "", value = ""] of rest.matchAll(
    /([a-z-]+)\s*:\s*([^;{}]+);/g,
  )) {
    if (!COLOR_PROPS.test(prop)) continue;
    const words =
      value
        .replace(/var\([^)]*\)/g, " ")
        .replace(/-?[\d.]+[a-z%]*/gi, " ")
        .match(/[a-z][a-z-]*/gi) ?? [];
    for (const w of words)
      if (!OK.has(w.toLowerCase())) found.push(`${prop}: ${w}`);
  }
  return found;
}
