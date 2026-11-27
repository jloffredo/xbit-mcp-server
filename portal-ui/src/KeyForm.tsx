import { useId, useState } from "react";
import type { Action } from "./api";
import { messagesFor, type Lang } from "./i18n";
import { isPlausibleKey } from "./validate";

export interface KeyFormProps {
  lang: Lang;
  /** The action in flight, if any. Every button is disabled while it runs. */
  busy: Action | null;
  /**
   * `opener` is the pressed button, for focus to return to after a confirm.
   * Passed explicitly: Safari doesn't focus a button on click.
   */
  onAction: (
    action: Action,
    key: string,
    opener: HTMLElement | null,
  ) => Promise<void>;
}

export function KeyForm({ lang, busy, onAction }: KeyFormProps) {
  const m = messagesFor(lang);
  const id = useId();
  const [key, setKey] = useState("");
  const [shown, setShown] = useState(false);
  const [invalid, setInvalid] = useState(false);

  async function run(action: Action, opener: HTMLElement | null) {
    const trimmed = key.trim();
    try {
      if (!isPlausibleKey(trimmed)) return setInvalid(true);
      setInvalid(false);
      await onAction(action, trimmed, opener);
    } finally {
      setKey(""); // U5: whatever happened
    }
  }

  const button = (
    action: Action,
    variant: "primary" | "secondary" | "danger",
  ) => (
    <button
      type="button"
      data-variant={variant}
      disabled={busy !== null}
      aria-busy={busy === action}
      onClick={(e) => {
        void run(action, e.currentTarget);
      }}
    >
      {busy === action && <span className="spinner" aria-hidden="true" />}
      {m[action]}
    </button>
  );

  // U17: one form, so the one key field serves all three sections.
  return (
    <form
      className="key-form"
      aria-busy={busy !== null}
      onSubmit={(e) => {
        e.preventDefault();
      }}
    >
      <section className="card" aria-labelledby={`${id}-connect`}>
        <h2 id={`${id}-connect`}>{m.connectHeading}</h2>
        <label htmlFor={`${id}-key`}>{m.keyLabel}</label>
        <div className="field-row">
          <input
            id={`${id}-key`}
            type={shown ? "text" : "password"}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={key}
            aria-invalid={invalid}
            aria-describedby={
              invalid ? `${id}-invalid ${id}-help` : `${id}-help`
            }
            onChange={(e) => {
              setKey(e.target.value);
            }}
          />
          <button
            type="button"
            data-variant="quiet"
            onClick={() => {
              setShown((s) => !s);
            }}
          >
            {shown ? m.hideKey : m.showKey}
          </button>
        </div>
        {invalid && (
          <p id={`${id}-invalid`} className="field-error" role="alert">
            {m.keyInvalid}
          </p>
        )}
        <p id={`${id}-help`} className="help">
          {m.keyHelp}
        </p>
        {button("register", "primary")}
      </section>

      <section className="card" aria-labelledby={`${id}-manage`}>
        <h2 id={`${id}-manage`}>{m.manageHeading}</h2>
        <div className="actions">
          {button("status", "secondary")}
          {button("reissue", "secondary")}
        </div>
      </section>

      <section className="card danger-zone" aria-labelledby={`${id}-danger`}>
        <h2 id={`${id}-danger`}>{m.dangerHeading}</h2>
        <p>{m.dangerText}</p>
        {button("revoke", "danger")}
      </section>

      {busy !== null && (
        <p className="sr-only" role="status">
          {m.busy}
        </p>
      )}
    </form>
  );
}
