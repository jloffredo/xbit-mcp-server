import { z } from "zod";

export interface Config {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
}

/** DCM settings for HTTP mode, where each request brings its own key. */
export interface DcmServerConfig {
  baseUrl: string;
  timeoutMs: number;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

// Messages are fixed strings so no env value (in particular the API key) can
// leak into them.
const ServerEnvSchema = z.object({
  DCM_BASE_URL: z
    .string({ error: "is required" })
    .refine(isHttpUrl, { error: "must be an http(s) URL" }),
  DCM_TIMEOUT_MS: z
    .string()
    .regex(/^\d+$/, { error: "must be a positive integer (milliseconds)" })
    .transform(Number)
    .refine((n) => n > 0, {
      error: "must be a positive integer (milliseconds)",
    })
    .optional(),
});

const EnvSchema = ServerEnvSchema.extend({
  DCM_API_KEY: z
    .string({ error: "is required" })
    .refine((v) => v.trim().length > 0, { error: "must not be empty" }),
});

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  const { DCM_BASE_URL, DCM_API_KEY, DCM_TIMEOUT_MS } = parseEnv(
    EnvSchema,
    env,
  );
  return {
    baseUrl: normalizeBaseUrl(DCM_BASE_URL),
    apiKey: DCM_API_KEY,
    timeoutMs: DCM_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS,
  };
}

/** Like loadConfig, but without DCM_API_KEY: HTTP mode gets keys per request. */
export function loadDcmServerConfig(
  env: Record<string, string | undefined> = process.env,
): DcmServerConfig {
  const { DCM_BASE_URL, DCM_TIMEOUT_MS } = parseEnv(ServerEnvSchema, env);
  return {
    baseUrl: normalizeBaseUrl(DCM_BASE_URL),
    timeoutMs: DCM_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS,
  };
}

const DEFAULT_TIMEOUT_MS = 30000;

function parseEnv<T extends z.ZodType>(
  schema: T,
  env: Record<string, string | undefined>,
): z.output<T> {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `  - ${String(issue.path[0])} ${issue.message}`,
    );
    throw new ConfigError(`Invalid DCM configuration:\n${problems.join("\n")}`);
  }
  return parsed.data;
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}
