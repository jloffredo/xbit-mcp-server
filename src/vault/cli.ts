import { ConfigError } from "../config.js";
import { VaultSchemaError, VaultUnavailableError } from "./errors.js";

// Shared error handling for the vault's operator commands. Prints messages we
// wrote and driver error codes only: never a DB URL, host, credential, key or
// token, and never a raw driver message (those can carry SQL parameters).

/** A driver error code like ER_ACCESS_DENIED_ERROR or ECONNREFUSED, if any. */
export function codeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code)
    ? code
    : undefined;
}

export function describeFailure(command: string, err: unknown): string {
  if (err instanceof ConfigError) return err.message;
  const code = codeOf(err instanceof Error ? (err.cause ?? err) : err);
  const suffix = code ? ` (${code})` : "";
  if (err instanceof VaultSchemaError) return `${err.message}${suffix}`;
  if (err instanceof VaultUnavailableError) {
    return `${command} failed: vault storage is unavailable${suffix}`;
  }
  return `${command} failed${suffix}`;
}

/** Run a command's main(); on failure print a safe message and exit 1. */
export function runCli(command: string, main: () => Promise<void>): void {
  main().catch((err: unknown) => {
    console.error(describeFailure(command, err));
    process.exitCode = 1;
  });
}
