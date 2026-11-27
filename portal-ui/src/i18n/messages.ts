import type { Timestamps, UiErrorCode } from "../api";
import type { NoticeKind } from "../notice";

/**
 * Every UI string (SPEC-portal-ui U11). Both tables are typed with this, so a
 * key or an error code missing from either one fails `tsc`. Strings with
 * variables are small functions.
 */
export interface Messages {
  title: string;
  intro: string;
  /** SPEC-exposure X16: one text per notice kind the server can ask for. */
  notices: Record<NoticeKind, string>;
  /** The toggle shows the other language, in that language. */
  switchLanguage: string;
  switchLanguageLabel: string;
  /** U16: the toggle names the theme it switches to. */
  darkTheme: string;
  lightTheme: string;

  /** Amendment 1 (U17): section headings and help texts. */
  connectHeading: string;
  keyHelp: string;
  manageHeading: string;
  dangerHeading: string;
  dangerText: string;

  keyLabel: string;
  showKey: string;
  hideKey: string;
  keyInvalid: string;

  register: string;
  status: string;
  reissue: string;
  revoke: string;
  busy: string;

  confirmReissueTitle: string;
  confirmReissueBody: string;
  confirmReissueButton: string;
  confirmRevokeTitle: string;
  confirmRevokeBody: string;
  confirmRevokeButton: string;
  cancel: string;

  account: (username: string, dcmUserId: number) => string;
  urlLabel: string;
  urlWarning: string;
  copy: string;
  copied: string;
  copyFallback: string;
  updated: string;
  updatedHint: string;
  timestamps: Record<keyof Timestamps, string>;
  never: string;
  notRegistered: string;
  notRegisteredHint: string;
  revoked: string;

  errors: Record<UiErrorCode, string>;
  /** Replaces `errors[code]` when the response gave a Retry-After. */
  errorsWithWait: Record<
    "rate_limited" | "vault_unavailable",
    (seconds: number) => string
  >;
}
