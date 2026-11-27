/**
 * U8: the API's rule (SPEC-portal-api P7) and nothing more. 1–1024 characters
 * of visible ASCII, checked after the caller trims the key.
 */
export function isPlausibleKey(key: string): boolean {
  return /^[!-~]{1,1024}$/.test(key);
}
