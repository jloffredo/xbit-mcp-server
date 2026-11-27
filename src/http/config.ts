import { readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import {
  ConfigError,
  loadDcmServerConfig,
  type DcmServerConfig,
} from "../config.js";
import { loadVaultConfig, type VaultConfig } from "../vault/index.js";

/** What createHttpApp needs, already validated. Tests construct it directly. */
export interface HttpConfig {
  /** Public origin, e.g. "https://mcp.example.org" (no trailing slash). */
  publicBaseUrl: string;
  /** Express `trust proxy`: used only to find the client IP. */
  trustProxy: boolean | number | string;
  /** Requests per minute per DCM user (H11). */
  rateLimitPerToken: number;
  /** 404s per minute per client IP before that IP is blocked (H11). */
  notFoundLimitPerIp: number;
  /** Directory of the built portal-ui, holding index.html (H16). */
  portalUiDir?: string;
  /** SPEC-exposure X15: a fixed notice kind the page shows; unset by default. */
  portalNotice?: PortalNotice;
}

/** X15: the only values PORTAL_NOTICE accepts. Never free text. */
export const PORTAL_NOTICES = ["sandbox-demo"] as const;
export type PortalNotice = (typeof PORTAL_NOTICES)[number];

/** Everything HTTP mode reads from env (SPEC-http-transport.md, "Configuration"). */
export interface HttpModeConfig {
  app: HttpConfig;
  listen: { host: string; port: number };
  dcm: DcmServerConfig;
  vault: VaultConfig;
  /** portal-api's per-IP limits (SPEC-portal-api P9, P14). */
  portal: PortalConfig;
}

export interface PortalConfig {
  /** `/api` requests per minute per client IP. */
  rateLimitPerIp: number;
  /** Rejected keys per 15 minutes per client IP before the IP is blocked. */
  keyRejectLimitPerIp: number;
}

/** Defaults from the spec's Configuration table. */
export const HTTP_DEFAULTS = {
  trustProxy: "loopback",
  rateLimitPerToken: 120,
  notFoundLimitPerIp: 20,
} as const satisfies Partial<HttpConfig>;

/** SPEC-portal-api "Configuration". */
export const PORTAL_DEFAULTS = {
  rateLimitPerIp: 10,
  keyRejectLimitPerIp: 5,
} as const satisfies PortalConfig;

// Same rules as src/config.ts and src/vault/config.ts: zod, fixed-string
// messages, no env value ever echoed back.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const TRUST_PRESETS = new Set(["loopback", "linklocal", "uniquelocal"]);
const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/;

function intInRange(min: number, max: number) {
  const message = `must be an integer from ${min} to ${max}`;
  return z
    .string()
    .regex(/^\d+$/, { error: message })
    .transform(Number)
    .refine((n) => n >= min && n <= max, { error: message });
}

type Check<T> = { ok: T } | { error: string };

/** A string field validated by `check`; errors are fixed strings, never the value. */
function custom<T>(check: (value: string) => Check<T>): z.ZodType<T, string> {
  return z.string().transform((value, ctx) => {
    const result = check(value);
    if ("error" in result) {
      ctx.addIssue({ code: "custom", message: result.error });
      return z.NEVER;
    }
    return result.ok;
  });
}

const fail = (error: string) => ({ error });

const PublicBaseUrl = z.string({ error: "is required" }).pipe(
  custom((value) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return fail("must be a URL like https://mcp.example.org");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return fail("must use https://");
    }
    if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname)) {
      return fail(
        "must use https:// (http:// is allowed only for localhost or 127.0.0.1)",
      );
    }
    if (url.username || url.password)
      return fail("must not contain credentials");
    if (url.pathname !== "/" || url.search || url.hash) {
      return fail("must be an origin only, with no path, query or fragment");
    }
    return { ok: url.origin };
  }),
);

const ListenHost = custom((value) =>
  isIP(value) || HOSTNAME.test(value)
    ? { ok: value }
    : fail("must be an IP address or hostname"),
);

/** `loopback` (and other Express presets), a hop count, or IPs/CIDRs, comma-separated. */
const TrustProxy = custom<number | string>((value) => {
  const message = fail(
    "must be loopback, a hop count, or comma-separated IPs/CIDRs",
  );
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    return hops <= 100 ? { ok: hops } : message;
  }
  const items = value.split(",").map((item) => item.trim());
  const ok = items.every((item) => TRUST_PRESETS.has(item) || isCidr(item));
  return ok ? { ok: items.join(",") } : message;
});

function isCidr(item: string): boolean {
  const [address = "", prefix, ...rest] = item.split("/");
  const version = isIP(address);
  if (version === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;
  return Number(prefix) <= (version === 4 ? 32 : 128);
}

const PortalUiDir = custom((path) => {
  try {
    if (!statSync(path).isDirectory()) throw new Error("not a directory");
    readFileSync(join(path, "index.html"));
  } catch {
    return fail("must be a readable directory containing index.html");
  }
  return { ok: path };
});

const PortalNoticeEnv = z.enum(PORTAL_NOTICES, {
  error: `must be one of: ${PORTAL_NOTICES.join(", ")}`,
});

const HttpEnvSchema = z
  .object({
    PUBLIC_BASE_URL: PublicBaseUrl,
    HTTP_HOST: ListenHost.optional(),
    HTTP_PORT: intInRange(1, 65535).optional(),
    HTTP_TRUST_PROXY: TrustProxy.optional(),
    HTTP_RATE_LIMIT_PER_TOKEN: intInRange(1, 100_000).optional(),
    HTTP_NOT_FOUND_LIMIT_PER_IP: intInRange(1, 100_000).optional(),
    PORTAL_UI_DIR: PortalUiDir.optional(),
    PORTAL_NOTICE: PortalNoticeEnv.optional(),
    PORTAL_RATE_LIMIT_PER_IP: intInRange(1, 10_000).optional(),
    PORTAL_KEY_REJECT_LIMIT_PER_IP: intInRange(1, 1000).optional(),
    // H18: a shared key must never be used in place of a user's key.
    DCM_API_KEY: z
      .undefined({ error: "must not be set in HTTP mode" })
      .optional(),
  })
  .superRefine((e, ctx) => {
    if (e.PORTAL_NOTICE === undefined) return;
    if (e.PORTAL_UI_DIR === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["PORTAL_NOTICE"],
        message: "requires PORTAL_UI_DIR",
      });
    } else if (!hasHeadEnd(join(e.PORTAL_UI_DIR, "index.html"))) {
      ctx.addIssue({
        code: "custom",
        path: ["PORTAL_NOTICE"],
        message: NO_HEAD_END,
      });
    }
  });

/** X15: the notice goes before </head>, so index.html must have one. */
export const NO_HEAD_END = "needs an index.html with a </head> tag";

export function hasHeadEnd(indexPath: string): boolean {
  try {
    return readFileSync(indexPath, "utf8").includes("</head>");
  } catch {
    return false;
  }
}

/**
 * Loads HTTP mode's whole configuration: DCM (without a key), vault, HTTP
 * and portal-api settings. Problems from all three are reported in one ConfigError.
 */
export function loadHttpConfig(
  env: Record<string, string | undefined> = process.env,
): HttpModeConfig {
  const problems: string[] = [];
  const attempt = <T>(load: () => T): T | undefined => {
    try {
      return load();
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      problems.push(err.message);
      return undefined;
    }
  };

  const dcm = attempt(() => loadDcmServerConfig(env));
  const vault = attempt(() => loadVaultConfig(env));
  const parsed = HttpEnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (issue) => `  - ${String(issue.path[0])} ${issue.message}`,
    );
    problems.push(`Invalid HTTP configuration:\n${lines.join("\n")}`);
  }
  if (!dcm || !vault || !parsed.success) {
    throw new ConfigError(problems.join("\n"));
  }

  const e = parsed.data;
  return {
    app: {
      publicBaseUrl: e.PUBLIC_BASE_URL,
      trustProxy: e.HTTP_TRUST_PROXY ?? HTTP_DEFAULTS.trustProxy,
      rateLimitPerToken:
        e.HTTP_RATE_LIMIT_PER_TOKEN ?? HTTP_DEFAULTS.rateLimitPerToken,
      notFoundLimitPerIp:
        e.HTTP_NOT_FOUND_LIMIT_PER_IP ?? HTTP_DEFAULTS.notFoundLimitPerIp,
      ...(e.PORTAL_UI_DIR !== undefined && { portalUiDir: e.PORTAL_UI_DIR }),
      ...(e.PORTAL_NOTICE !== undefined && { portalNotice: e.PORTAL_NOTICE }),
    },
    listen: { host: e.HTTP_HOST ?? "127.0.0.1", port: e.HTTP_PORT ?? 3000 },
    dcm,
    vault,
    portal: {
      rateLimitPerIp:
        e.PORTAL_RATE_LIMIT_PER_IP ?? PORTAL_DEFAULTS.rateLimitPerIp,
      keyRejectLimitPerIp:
        e.PORTAL_KEY_REJECT_LIMIT_PER_IP ?? PORTAL_DEFAULTS.keyRejectLimitPerIp,
    },
  };
}
