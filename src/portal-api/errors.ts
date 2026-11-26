/** Error codes this router can answer with (SPEC-portal-api "Errors"). */
export type PortalErrorCode =
  | "malformed_json"
  | "invalid_request"
  | "key_rejected"
  | "account_inactive"
  | "not_registered"
  | "not_found"
  | "method_not_allowed"
  | "body_too_large"
  | "unsupported_media"
  | "rate_limited"
  | "internal"
  | "dcm_unavailable"
  | "vault_unavailable";

/**
 * A failure with a fixed code. The message is the code itself and never
 * carries anything the client sent; the response text comes from the error
 * table (added in Task 2).
 */
export class PortalError extends Error {
  override name = "PortalError";

  constructor(readonly code: PortalErrorCode) {
    super(code);
  }
}
