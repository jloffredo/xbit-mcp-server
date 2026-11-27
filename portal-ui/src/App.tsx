import { useCallback, useEffect, useRef, useState } from "react";
import { callApi, type Action, type ApiResult, type FetchFn } from "./api";
import type { ClipboardLike } from "./CopyField";
import { messagesFor, pickLanguage, type Lang } from "./i18n";
import { KeyForm } from "./KeyForm";
import { ResultPanel } from "./ResultPanel";

export interface AppProps {
  /** Injected in tests; the browser's fetch otherwise. */
  fetchFn?: FetchFn;
  /**
   * Injected in tests; navigator.clipboard otherwise, which is absent on plain
   * http. `null` means no clipboard at all.
   */
  clipboard?: ClipboardLike | null;
}

export function App({ fetchFn, clipboard = navigator.clipboard }: AppProps) {
  const [lang] = useState<Lang>(() => pickLanguage(navigator.language));
  const [busy, setBusy] = useState<Action | null>(null);
  const [result, setResult] = useState<ApiResult | null>(null);
  // U10: a ref, so a second click in the same tick can't start a request.
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const m = messagesFor(lang);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const onAction = useCallback(
    async (action: Action, key: string) => {
      if (inFlight.current) return;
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

  return (
    <main>
      <header>
        <h1>{m.title}</h1>
        <p>{m.intro}</p>
      </header>
      <KeyForm lang={lang} busy={busy} onAction={onAction} />
      <ResultPanel lang={lang} result={result} clipboard={clipboard} />
    </main>
  );
}
