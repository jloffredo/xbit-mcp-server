/**
 * HTTP-mode settings, already validated. `loadHttpConfig(env)` (Task 7) builds
 * this from the environment; tests construct it directly.
 */
export interface HttpConfig {
  /** Public origin, e.g. "https://mcp.example.org" (no trailing slash). */
  publicBaseUrl: string;
  /** Express `trust proxy`: used only to find the client IP. */
  trustProxy: boolean | number | string;
  /** Requests per minute per DCM user (H11). */
  rateLimitPerToken: number;
  /** 404s per minute per client IP before that IP is blocked (H11). */
  notFoundLimitPerIp: number;
}

/** Defaults from the spec's Configuration table. */
export const HTTP_DEFAULTS = {
  trustProxy: "loopback",
  rateLimitPerToken: 120,
  notFoundLimitPerIp: 20,
} as const satisfies Partial<HttpConfig>;
