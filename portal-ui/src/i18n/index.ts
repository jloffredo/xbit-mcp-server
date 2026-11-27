import type { UiErrorCode } from "../api";
import { en } from "./en";
import { es } from "./es";
import type { Messages } from "./messages";

export type { Messages } from "./messages";

export type Lang = "en" | "es";

const TABLES: Record<Lang, Messages> = { en, es };

/** U11: `es` and `es-*` give Spanish, anything else English. */
export function pickLanguage(navigatorLanguage: string): Lang {
  const tag = navigatorLanguage.toLowerCase();
  return tag === "es" || tag.startsWith("es-") ? "es" : "en";
}

export function messagesFor(lang: Lang): Messages {
  return TABLES[lang];
}

/** The text for an error, with the wait when the response gave one. */
export function errorText(
  lang: Lang,
  code: UiErrorCode,
  retryAfterSec?: number,
): string {
  const m = TABLES[lang];
  if (
    retryAfterSec !== undefined &&
    (code === "rate_limited" || code === "vault_unavailable")
  ) {
    return m.errorsWithWait[code](retryAfterSec);
  }
  return m.errors[code];
}

/**
 * U3: a timestamp in the viewer's time zone, with the zone shown. The
 * browser's own locale is used when it's in the current language, so es-AR
 * keeps its date order. (`dateStyle` can't be combined with `timeZoneName`,
 * so the parts are listed one by one.)
 */
export function formatDate(
  lang: Lang,
  iso: string,
  navigatorLanguage: string = navigator.language,
  timeZone?: string,
): string {
  const locale =
    pickLanguage(navigatorLanguage) === lang ? navigatorLanguage : lang;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    ...(timeZone ? { timeZone } : {}),
  };
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    // An invalid navigator.language tag.
    return new Intl.DateTimeFormat(lang, options).format(date);
  }
}
