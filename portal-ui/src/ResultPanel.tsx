import type { ApiResult } from "./api";
import { CopyField, type ClipboardLike } from "./CopyField";
import { errorText, messagesFor, type Lang } from "./i18n";

export interface ResultPanelProps {
  lang: Lang;
  result: ApiResult | null;
  clipboard: ClipboardLike | null | undefined;
}

/** The last action's result, announced politely; errors are alerts. */
export function ResultPanel({ lang, result, clipboard }: ResultPanelProps) {
  return (
    <section className="result" aria-live="polite">
      {result && <Result lang={lang} result={result} clipboard={clipboard} />}
    </section>
  );
}

function Result({
  lang,
  result,
  clipboard,
}: ResultPanelProps & { result: ApiResult }) {
  const m = messagesFor(lang);
  if (!result.ok) {
    return (
      <p className="error" role="alert">
        {errorText(lang, result.error, result.retryAfterSec)}
      </p>
    );
  }

  const body = result.body;
  const account = <p>{m.account(body.username, body.dcmUserId)}</p>;
  switch (body.kind) {
    case "created":
    case "reissued":
      return (
        <>
          {account}
          {/* key: a new URL starts with a fresh Copy state */}
          <CopyField
            key={body.mcpUrl}
            lang={lang}
            url={body.mcpUrl}
            clipboard={clipboard}
          />
          <p className="warning">{m.urlWarning}</p>
        </>
      );
    case "updated":
      return (
        <>
          {account}
          <p>{m.updated}</p>
          <p className="hint">{m.updatedHint}</p>
        </>
      );
    default:
      // Status and revoke results arrive with Tasks 6 and 7.
      return account;
  }
}
