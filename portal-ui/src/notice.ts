/**
 * SPEC-exposure X16: the notice the server asks for with
 * `<meta name="xbit-portal-notice" content="…">` (X15). Only known kinds are
 * shown; their text lives in the message tables, never in the page.
 */
export const NOTICE_KINDS = ["sandbox-demo"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

const isNoticeKind = (value: string): value is NoticeKind =>
  (NOTICE_KINDS as readonly string[]).includes(value);

export function readNotice(doc: Document): NoticeKind | null {
  const content = doc
    .querySelector('meta[name="xbit-portal-notice"]')
    ?.getAttribute("content");
  return content != null && isNoticeKind(content) ? content : null;
}
