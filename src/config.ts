import { z } from "zod";

export interface Config {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

// Messages are fixed strings so no env value (in particular the API key) can
// leak into them.
const EnvSchema = z.object({
  DCM_BASE_URL: z
    .string({ error: "is required" })
    .refine(isHttpUrl, { error: "must be an http(s) URL" }),
  DCM_API_KEY: z
    .string({ error: "is required" })
    .refine((v) => v.trim().length > 0, { error: "must not be empty" }),
  DCM_TIMEOUT_MS: z
    .string()
    .regex(/^\d+$/, { error: "must be a positive integer (milliseconds)" })
    .transform(Number)
    .refine((n) => n > 0, {
      error: "must be a positive integer (milliseconds)",
    })
    .optional(),
});

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `  - ${String(issue.path[0])} ${issue.message}`,
    );
    throw new ConfigError(`Invalid DCM configuration:\n${problems.join("\n")}`);
  }
  const { DCM_BASE_URL, DCM_API_KEY, DCM_TIMEOUT_MS } = parsed.data;
  return {
    baseUrl: DCM_BASE_URL.replace(/\/+$/, ""),
    apiKey: DCM_API_KEY,
    timeoutMs: DCM_TIMEOUT_MS ?? 30000,
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}
