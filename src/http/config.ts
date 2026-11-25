/**
 * HTTP-mode settings, already validated. `loadHttpConfig(env)` (Task 7) builds
 * this from the environment; tests construct it directly.
 */
export interface HttpConfig {
  /** Public origin, e.g. "https://mcp.example.org" (no trailing slash). */
  publicBaseUrl: string;
}
