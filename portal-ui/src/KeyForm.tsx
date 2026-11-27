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

const ACTIONS: Action[] = ["register", "status", "reissue", "revoke"];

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

  return (
    <form
      className="key-form"
      aria-busy={busy !== null}
      onSubmit={(e) => {
        e.preventDefault();
      }}
    >
      <label htmlFor={`${id}-key`}>{m.keyLabel}</label>
      <div className="key-row">
        <input
          id={`${id}-key`}
          type={shown ? "text" : "password"}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={key}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-invalid` : undefined}
          onChange={(e) => {
            setKey(e.target.value);
          }}
        />
        <button
          type="button"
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
      <div className="actions">
        {ACTIONS.map((action) => (
          <button
            key={action}
            type="button"
            className={action === "revoke" ? "danger" : undefined}
            disabled={busy !== null}
            aria-busy={busy === action}
            onClick={(e) => {
              void run(action, e.currentTarget);
            }}
          >
            {m[action]}
          </button>
        ))}
      </div>
      {busy !== null && (
        <p className="busy" role="status">
          {m.busy}
        </p>
      )}
    </form>
  );
}
