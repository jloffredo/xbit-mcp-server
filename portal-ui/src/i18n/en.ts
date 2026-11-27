import type { Messages } from "./messages";

export const en: Messages = {
  title: "xBit MCP portal",
  intro:
    "Paste your DCM API key to get your personal MCP URL, or to manage the one you have.",
  notices: {
    "sandbox-demo":
      "Demo server: it uses the DCM sandbox only, and any registration may be deleted at any time. Sandbox keys change every day: register the new key and your MCP URL stays the same.",
  },
  switchLanguage: "Español",
  switchLanguageLabel: "Cambiar a español",
  darkTheme: "Dark theme",
  lightTheme: "Light theme",

  connectHeading: "Connect",
  keyHelp:
    "Every action checks your key with DCM. Registering stores it encrypted on the server; this page never keeps it.",
  manageHeading: "Manage your registration",
  dangerHeading: "Danger zone",
  dangerText: "Deleting stops your URL at once and removes your stored key.",

  keyLabel: "DCM API key",
  showKey: "Show key",
  hideKey: "Hide key",
  keyInvalid:
    "Enter your DCM API key: up to 1024 characters, with no spaces or accented letters.",

  register: "Get my MCP URL / Update key",
  status: "Check status",
  reissue: "Get a new URL",
  revoke: "Delete registration",
  busy: "Working…",

  confirmReissueTitle: "Get a new URL?",
  confirmReissueBody: "Your current URL stops working immediately.",
  confirmReissueButton: "Get a new URL",
  confirmRevokeTitle: "Delete your registration?",
  confirmRevokeBody: "Your URL stops working and your stored key is deleted.",
  confirmRevokeButton: "Delete registration",
  cancel: "Cancel",

  account: (username, dcmUserId) => `DCM account: ${username} (#${dcmUserId})`,
  urlLabel: "Your MCP URL",
  urlWarning:
    "Save this URL now. It won't be shown again. Anyone with it can read DCM as you.",
  copy: "Copy",
  copied: "Copied",
  copyFallback: "Press Ctrl+C / ⌘C to copy",
  updated: "Key updated. Your existing URL keeps working.",
  updatedHint: "Lost your URL? Use “Get a new URL”.",
  timestamps: {
    createdAt: "Registered",
    keyUpdatedAt: "Key last updated",
    tokenIssuedAt: "Current URL issued",
    lastUsedAt: "URL last used",
    expiresAt: "Expires if unused until",
  },
  never: "Never",
  notRegistered: "No registration yet.",
  notRegisteredHint: "Use “Get my MCP URL” to create one.",
  revoked: "Registration deleted. Your URL no longer works.",

  errors: {
    malformed_json:
      "The request could not be read. Reload the page and try again.",
    invalid_request:
      "That doesn't look like a DCM API key. Check that you copied the whole key.",
    key_rejected:
      "DCM did not accept this API key. Check that you copied your current key.",
    account_inactive: "This DCM account is inactive.",
    not_registered:
      "There is no registration for this DCM account. Use “Get my MCP URL” first.",
    not_found: "The portal could not find that request. Reload the page.",
    method_not_allowed: "The portal refused that request. Reload the page.",
    body_too_large: "The key is too long.",
    unsupported_media: "The portal refused that request. Reload the page.",
    rate_limited: "Too many attempts. Wait a little and try again.",
    internal: "Something went wrong on the server. Try again later.",
    dcm_unavailable: "Could not check the key with DCM. Try again later.",
    vault_unavailable:
      "The service is temporarily unavailable. Try again later.",
    blocked:
      "The request was blocked. Check that you opened the portal at its usual address.",
    server_error: "The server is not responding. Try again later.",
    network: "Could not reach the server. Check your connection.",
    unexpected_response:
      "The server sent an unexpected answer. Try again later.",
  },
  errorsWithWait: {
    rate_limited: (s) =>
      `Too many attempts. Try again in ${s} ${s === 1 ? "second" : "seconds"}.`,
    vault_unavailable: (s) =>
      `The service is temporarily unavailable. Try again in ${s} ${s === 1 ? "second" : "seconds"}.`,
  },
};
