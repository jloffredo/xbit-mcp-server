import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { KeyVault } from "../vault/index.js";

export interface ServeOptions {
  app: RequestListener;
  vault: Pick<KeyVault, "close">;
  host: string;
  port: number;
  /** How long stop() waits for in-flight requests. Default: 10 s (H17). */
  shutdownTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface RunningServer {
  server: Server;
  /** The bound port (useful when `port` was 0). */
  port: number;
  /**
   * Stops accepting connections, waits for in-flight requests (destroying
   * whatever is left after the timeout), then closes the vault. Idempotent.
   */
  stop(): Promise<void>;
}

/** Listens and manages graceful shutdown. Never logs URLs, tokens or keys. */
export async function serve(options: ServeOptions): Promise<RunningServer> {
  const log = options.log ?? ((line) => void process.stdout.write(`${line}\n`));
  const event = (name: string, fields: Record<string, unknown> = {}) =>
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        level: "info",
        event: name,
        ...fields,
      }),
    );

  const server = createServer(options.app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  event("listening", { host: options.host, port });

  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping ??= (async () => {
      event("stopping");
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      server.closeIdleConnections();
      const timer = setTimeout(
        () => server.closeAllConnections(),
        options.shutdownTimeoutMs ?? 10_000,
      );
      await closed;
      clearTimeout(timer);
      await options.vault.close();
      event("stopped");
    })();
    return stopping;
  };

  return { server, port, stop };
}
