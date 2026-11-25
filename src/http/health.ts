import type { RequestHandler } from "express";
import type { KeyVault } from "../vault/index.js";

// H15. Both bodies are fixed status words. They never read a token, call DCM
// or reveal why the vault is unavailable, which is what makes it safe to
// serve them ahead of the Host/Origin guard (for probes that send Host: <ip>).

/** Liveness: the process is up. Touches nothing. */
export const healthz: RequestHandler = (_req, res) => {
  res.json({ status: "ok" });
};

/** Readiness: the vault's database answers within `timeoutMs`. */
export function readyz(
  vault: Pick<KeyVault, "ping">,
  timeoutMs: number,
): RequestHandler {
  return async (_req, res) => {
    const ready = await withTimeout(vault.ping(), timeoutMs).then(
      () => true,
      () => false,
    );
    res
      .status(ready ? 200 : 503)
      .json({ status: ready ? "ready" : "unavailable" });
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
