import { describe, expect, test } from "vitest";
import { API_ERROR_CODES, UI_ONLY_ERROR_CODES } from "../src/api";
import {
  errorText,
  formatDate,
  messagesFor,
  pickLanguage,
  type Lang,
  type Messages,
} from "../src/i18n";

const LANGS: Lang[] = ["en", "es"];
const ALL_CODES = [...API_ERROR_CODES, ...UI_ONLY_ERROR_CODES];

/** Every leaf path, with functions called on sample arguments. */
function leaves(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (typeof value === "function") {
    return [[path, String((value as (...a: unknown[]) => unknown)("ana", 42))]];
  }
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
    leaves(v, path ? `${path}.${k}` : k),
  );
}

describe("U11: pickLanguage", () => {
  test.each(["es-AR", "es", "ES", "es-419", "es-ES"])("%j → es", (tag) =>
    expect(pickLanguage(tag)).toBe("es"),
  );
  test.each(["en-US", "fr", "", "eo", "est"])("%j → en", (tag) =>
    expect(pickLanguage(tag)).toBe("en"),
  );
});

describe("U11: string tables", () => {
  test("both tables have the same keys", () => {
    const keys = (m: Messages) =>
      leaves(m)
        .map(([k]) => k)
        .sort();
    expect(keys(messagesFor("es"))).toEqual(keys(messagesFor("en")));
  });

  test.each(LANGS)("every %s string is non-empty", (lang) => {
    for (const [key, text] of leaves(messagesFor(lang))) {
      expect(text.trim(), key).not.toBe("");
    }
  });

  test.each(LANGS)("%s has a text for every UiErrorCode", (lang) => {
    const m = messagesFor(lang);
    expect(Object.keys(m.errors).sort()).toEqual([...ALL_CODES].sort());
  });

  test("the two languages really differ, apart from the product name", () => {
    const en = Object.fromEntries(leaves(messagesFor("en")));
    const same = leaves(messagesFor("es"))
      .filter(([k, v]) => en[k] === v)
      .map(([k]) => k);
    expect(same).toEqual(["title"]);
    expect(messagesFor("es").title).toBe("xBit MCP portal");
  });

  test("the account line has the username and id", () => {
    expect(messagesFor("en").account("ana", 42)).toBe("DCM account: ana (#42)");
    expect(messagesFor("es").account("ana", 42)).toBe(
      "Cuenta de DCM: ana (#42)",
    );
  });
});

describe("U9: errorText", () => {
  test.each(LANGS)("%s: the wait shows only for the two codes", (lang) => {
    expect(errorText(lang, "rate_limited", 30)).toContain("30");
    expect(errorText(lang, "vault_unavailable", 5)).toContain("5");
    expect(errorText(lang, "rate_limited")).toBe(
      messagesFor(lang).errors.rate_limited,
    );
    expect(errorText(lang, "internal", 30)).toBe(
      messagesFor(lang).errors.internal,
    );
  });

  test("singular and plural seconds", () => {
    expect(errorText("en", "rate_limited", 1)).toContain("1 second.");
    expect(errorText("en", "rate_limited", 2)).toContain("2 seconds.");
    expect(errorText("es", "rate_limited", 1)).toContain("1 segundo.");
    expect(errorText("es", "rate_limited", 2)).toContain("2 segundos.");
  });
});

describe("U3: formatDate", () => {
  const ISO = "2026-11-01T10:00:00.000Z";

  test("shows the time zone", () => {
    expect(formatDate("en", ISO, "en-US", "UTC")).toBe(
      "Nov 1, 2026, 10:00 AM UTC",
    );
    expect(formatDate("es", ISO, "es-ES", "UTC")).toMatch(/2026.*10:00.*UTC/);
  });

  test("uses the browser locale when it's in the current language", () => {
    expect(
      formatDate("es", ISO, "es-AR", "America/Argentina/Buenos_Aires"),
    ).toMatch(/7:00.*(ART|GMT-3)/);
  });

  test("falls back to the language when the browser locale is in the other one", () => {
    expect(formatDate("en", ISO, "es-AR", "UTC")).toBe(
      formatDate("en", ISO, "en", "UTC"),
    );
  });

  test("falls back to the language for an invalid locale tag", () => {
    expect(formatDate("es", ISO, "es-!!", "UTC")).toBe(
      formatDate("es", ISO, "es", "UTC"),
    );
  });

  test("uses navigator.language and the local zone by default", () => {
    expect(formatDate("en", ISO)).toMatch(/2026/);
  });

  test("an unparseable value is returned as is", () => {
    expect(formatDate("en", "soon", "en")).toBe("soon");
  });
});
