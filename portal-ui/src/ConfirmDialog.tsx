import { useEffect, useId, useRef } from "react";
import { messagesFor, type Lang } from "./i18n";

export type ConfirmAction = "reissue" | "revoke";

export interface ConfirmDialogProps {
  lang: Lang;
  action: ConfirmAction;
  onConfirm: () => void;
  /** Cancel, Escape (the dialog's `cancel` event) or any other close. */
  onCancel: () => void;
}

/**
 * U4: a native modal <dialog>, opened on mount and closed on unmount. Focus
 * starts on Cancel, the safe choice.
 */
export function ConfirmDialog({
  lang,
  action,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const m = messagesFor(lang);
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (!el.open) el.showModal();
    cancel.current?.focus();
    return () => {
      if (el.open) el.close();
    };
  }, []);

  const text =
    action === "reissue"
      ? {
          title: m.confirmReissueTitle,
          body: m.confirmReissueBody,
          button: m.confirmReissueButton,
        }
      : {
          title: m.confirmRevokeTitle,
          body: m.confirmRevokeBody,
          button: m.confirmRevokeButton,
        };

  return (
    <dialog
      ref={dialog}
      className="confirm"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      onCancel={(e) => {
        // Escape: the parent closes the dialog by unmounting it.
        e.preventDefault();
        onCancel();
      }}
      // The browser can also close it without a cancelable `cancel` event
      // (Chromium's close watcher, on a repeated Escape). That's a Cancel too;
      // after a Confirm or Cancel it's a no-op, since nothing is pending.
      onClose={onCancel}
    >
      <h2 id={`${id}-title`}>{text.title}</h2>
      <p id={`${id}-body`}>{text.body}</p>
      <div className="actions">
        <button
          ref={cancel}
          type="button"
          data-variant="secondary"
          onClick={onCancel}
        >
          {m.cancel}
        </button>
        <button
          type="button"
          data-variant={action === "revoke" ? "danger" : "primary"}
          onClick={onConfirm}
        >
          {text.button}
        </button>
      </div>
    </dialog>
  );
}
