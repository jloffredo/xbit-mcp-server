import type { ApiResult, Timestamps } from "./api";
import { CopyField, type ClipboardLike } from "./CopyField";
import { Icon } from "./Icon";
import { errorText, formatDate, messagesFor, type Lang } from "./i18n";

const TIMESTAMP_ORDER: (keyof Timestamps)[] = [
  "createdAt",
  "keyUpdatedAt",
  "tokenIssuedAt",
  "lastUsedAt",
  "expiresAt",
];

export interface ResultPanelProps {
  lang: Lang;
  result: ApiResult | null;
  clipboard: ClipboardLike | null | undefined;
}

/** The last action's result, announced politely; errors are alerts. */
export function ResultPanel({ lang, result, clipboard }: ResultPanelProps) {
  return (
    <section className="result" aria-live="polite">
      {result && (
        <div
          className="result-card"
          data-tone={result.ok ? "success" : "error"}
        >
          <Result lang={lang} result={result} clipboard={clipboard} />
        </div>
      )}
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
        <Icon name="alert" />
        <span>{errorText(lang, result.error, result.retryAfterSec)}</span>
      </p>
    );
  }

  const body = result.body;
  const account = (
    <p className="account">
      <Icon name="check" />
      <span>{m.account(body.username, body.dcmUserId)}</span>
    </p>
  );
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
          <p className="callout">
            <Icon name="warning" />
            <span>{m.urlWarning}</span>
          </p>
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
    case "revoked":
      return (
        <>
          {account}
          <p>{m.revoked}</p>
        </>
      );
    case "status":
      if (!body.registered) {
        return (
          <>
            {account}
            <p>{m.notRegistered}</p>
            <p className="hint">{m.notRegisteredHint}</p>
          </>
        );
      }
      return (
        <>
          {account}
          <dl className="timestamps">
            {TIMESTAMP_ORDER.map((field) => {
              const iso = body.timestamps[field];
              return (
                <div key={field}>
                  <dt>{m.timestamps[field]}</dt>
                  <dd>
                    {iso === null ? (
                      m.never
                    ) : (
                      <time dateTime={iso}>{formatDate(lang, iso)}</time>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        </>
      );
  }
}
