import { useCallback, useEffect, useRef, useState } from "react";
import { callApi, type Action, type ApiResult, type FetchFn } from "./api";
import { ConfirmDialog, type ConfirmAction } from "./ConfirmDialog";
import type { ClipboardLike } from "./CopyField";
import { messagesFor, pickLanguage, type Lang } from "./i18n";
import { Icon } from "./Icon";
import { KeyForm } from "./KeyForm";
import { readNotice } from "./notice";
import { ResultPanel } from "./ResultPanel";
import { useSystemTheme, type Theme } from "./theme";

export interface AppProps {
  /** Injected in tests; the browser's fetch otherwise. */
  fetchFn?: FetchFn;
  /**
   * Injected in tests; navigator.clipboard otherwise, which is absent on plain
   * http. `null` means no clipboard at all.
   */
  clipboard?: ClipboardLike | null;
}

/** A confirm in progress. The key lives here only while the dialog is open. */
interface Pending {
  action: ConfirmAction;
  key: string;
  /** Settles KeyForm's onAction, which then clears the field (U5). */
  resolve: () => void;
  opener: HTMLElement | null;
}

const needsConfirm = (action: Action): action is ConfirmAction =>
  action === "reissue" || action === "revoke";

export function App({ fetchFn, clipboard = navigator.clipboard }: AppProps) {
  // U11: from the browser, then the toggle, for this visit only. Never stored.
  const [lang, setLang] = useState<Lang>(() =>
    pickLanguage(navigator.language),
  );
  // U16: null follows the system; a toggle overrides it for this visit only.
  const systemTheme = useSystemTheme();
  const [chosenTheme, setChosenTheme] = useState<Theme | null>(null);
  const theme = chosenTheme ?? systemTheme;
  // X16: read once, before the first render, so the page never shifts.
  const [notice] = useState(() => readNotice(document));
  const [busy, setBusy] = useState<Action | null>(null);
  const [result, setResult] = useState<ApiResult | null>(null);
  const [confirming, setConfirming] = useState<ConfirmAction | null>(null);
  // U10: refs, so a second click in the same tick can't start a request.
  const inFlight = useRef(false);
  const pending = useRef<Pending | null>(null);
  const mounted = useRef(false);
  // U4: where focus goes back once the dialog and its request are done.
  const focusAfter = useRef<HTMLElement | null>(null);
  const m = messagesFor(lang);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current = null;
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    const root = document.documentElement;
    if (chosenTheme) root.dataset.theme = chosenTheme;
    return () => {
      delete root.dataset.theme;
    };
  }, [chosenTheme]);

  useEffect(() => {
    // Only once the buttons are enabled again: a disabled one can't take focus.
    if (busy === null && confirming === null && focusAfter.current) {
      focusAfter.current.focus();
      focusAfter.current = null;
    }
  }, [busy, confirming]);

  const send = useCallback(
    async (action: Action, key: string) => {
      inFlight.current = true;
      setBusy(action);
      try {
        const next = await callApi(action, key, fetchFn);
        if (mounted.current) setResult(next);
      } finally {
        inFlight.current = false;
        if (mounted.current) setBusy(null);
      }
    },
    [fetchFn],
  );

  const onAction = useCallback(
    async (action: Action, key: string, opener: HTMLElement | null) => {
      if (inFlight.current || pending.current) return;
      if (!needsConfirm(action)) {
        await send(action, key);
        return;
      }
      await new Promise<void>((resolve) => {
        pending.current = { action, key, resolve, opener };
        setConfirming(action);
      });
    },
    [send],
  );

  const close = useCallback(
    async (confirmed: boolean) => {
      const p = pending.current;
      if (!p) return;
      pending.current = null; // the key leaves the ref on every close path
      focusAfter.current = p.opener;
      setConfirming(null);
      try {
        if (confirmed) await send(p.action, p.key);
      } finally {
        p.resolve();
      }
    },
    [send],
  );

  return (
    <main>
      {notice && (
        <p className="notice" role="note">
          <Icon name="warning" />
          <span>{m.notices[notice]}</span>
        </p>
      )}
      <header className="app-header">
        <div className="brand">
          <h1>{m.title}</h1>
          <p>{m.intro}</p>
        </div>
        <div className="toggles">
          <button
            type="button"
            className="lang-toggle"
            data-variant="quiet"
            lang={lang === "en" ? "es" : "en"}
            aria-label={m.switchLanguageLabel}
            onClick={() => {
              setLang((l) => (l === "en" ? "es" : "en"));
            }}
          >
            {m.switchLanguage}
          </button>
          <button
            type="button"
            className="theme-toggle"
            data-variant="quiet"
            onClick={() => {
              setChosenTheme(theme === "dark" ? "light" : "dark");
            }}
          >
            {theme === "dark" ? m.lightTheme : m.darkTheme}
          </button>
        </div>
      </header>
      <KeyForm lang={lang} busy={busy} onAction={onAction} />
      <ResultPanel lang={lang} result={result} clipboard={clipboard} />
      {confirming && (
        <ConfirmDialog
          lang={lang}
          action={confirming}
          onConfirm={() => {
            void close(true);
          }}
          onCancel={() => {
            void close(false);
          }}
        />
      )}
    </main>
  );
}
