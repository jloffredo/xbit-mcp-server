export type QueryValue = string | number | boolean | undefined;
export type Query = Record<string, QueryValue>;

export interface DcmClientOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  /**
   * Tool-result text for a 401, carried on the DcmHttpError. HTTP mode sets it
   * to point users at the portal; stdio leaves it unset (v1 message).
   */
  unauthorizedMessage?: string | undefined;
  fetch?: typeof fetch;
}

/** DCM answered with a non-2xx status. Holds no request headers or body. */
export class DcmHttpError extends Error {
  override name = "DcmHttpError";

  constructor(
    readonly status: number,
    readonly path: string,
    /** Set only on a 401, when the client was configured with one. */
    readonly unauthorizedMessage?: string,
  ) {
    super(`DCM returned HTTP ${status} for GET ${path}`);
  }
}

/** The request never produced a response (DNS, TLS, refused, timeout). */
export class DcmNetworkError extends Error {
  override name = "DcmNetworkError";

  constructor(
    readonly path: string,
    readonly timedOut: boolean,
  ) {
    super(
      timedOut
        ? `DCM request timed out for GET ${path}`
        : `Could not reach DCM for GET ${path}`,
    );
  }
}

/**
 * Read-only DCM API client. `get` is deliberately the only public method so
 * no caller can issue a write.
 */
export class DcmClient {
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #timeoutMs: number;
  readonly #unauthorizedMessage: string | undefined;
  readonly #fetch: typeof fetch;

  constructor(options: DcmClientOptions) {
    this.#baseUrl = options.baseUrl;
    this.#apiKey = options.apiKey;
    this.#timeoutMs = options.timeoutMs;
    this.#unauthorizedMessage = options.unauthorizedMessage;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async get(path: string, query: Query = {}): Promise<unknown> {
    const signal = AbortSignal.timeout(this.#timeoutMs);
    let response: Response;
    try {
      response = await this.#fetch(buildUrl(this.#baseUrl, path, query), {
        method: "GET",
        headers: { "api-key": this.#apiKey, accept: "application/json" },
        signal,
      });
    } catch {
      // The underlying error is dropped on purpose: its message may include
      // the URL or other request details we do not want surfaced.
      throw new DcmNetworkError(path, signal.aborted);
    }

    if (!response.ok) {
      throw new DcmHttpError(
        response.status,
        path,
        response.status === 401 ? this.#unauthorizedMessage : undefined,
      );
    }
    return parseBody(await response.text());
  }
}

function buildUrl(baseUrl: string, path: string, query: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.append(key, String(value));
  }
  const search = params.toString();
  return `${baseUrl}${path}${search ? `?${search}` : ""}`;
}

function parseBody(text: string): unknown {
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
