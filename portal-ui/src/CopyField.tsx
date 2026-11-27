import { useEffect, useId, useRef, useState } from "react";
import { messagesFor, type Lang } from "./i18n";

export type ClipboardLike = Pick<Clipboard, "writeText">;

export interface CopyFieldProps {
  lang: Lang;
  url: string;
  clipboard: ClipboardLike | null | undefined;
}

const COPIED_MS = 2000;

/** U7: a read-only URL field and a Copy button, with a select-and-hint fallback. */
export function CopyField({ lang, url, clipboard }: CopyFieldProps) {
  const m = messagesFor(lang);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"idle" | "copied" | "fallback">("idle");

  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => {
      setState("idle");
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [state]);

  async function copy() {
    try {
      if (!clipboard) throw new Error("no clipboard");
      await clipboard.writeText(url);
      setState("copied");
    } catch {
      input.current?.select();
      setState("fallback");
    }
  }

  return (
    <div className="copy-field">
      <label htmlFor={`${id}-url`}>{m.urlLabel}</label>
      <div className="field-row">
        <input
          id={`${id}-url`}
          ref={input}
          type="text"
          className="mono"
          readOnly
          value={url}
          spellCheck={false}
          onFocus={(e) => {
            e.target.select();
          }}
        />
        <button
          type="button"
          data-variant="primary"
          onClick={() => {
            void copy();
          }}
        >
          {m.copy}
        </button>
      </div>
      <p className="copy-status" role="status">
        {state === "copied"
          ? m.copied
          : state === "fallback"
            ? m.copyFallback
            : ""}
      </p>
    </div>
  );
}
