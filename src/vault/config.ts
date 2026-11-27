import { readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { ConfigError } from "../config.js";
import { MasterKeyRing, parseMasterKeyRing } from "./crypto.js";
import { VaultInputError } from "./errors.js";

// Vault env parsing (SPEC-key-vault.md, "Configuration"). Same rules as
// src/config.ts: zod, fixed-string messages, no env value ever echoed back.

export type VaultDbTls = { mode: "required"; ca?: Buffer } | { mode: "off" };

export interface VaultDbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  tls: VaultDbTls;
  poolSize: number;
  /**
   * A13: a pooled connection idle longer than this, or first seen longer ago
   * than maxLifetimeSeconds, is destroyed instead of used. Absent for
   * db:migrate, which uses one short-lived connection; the store then uses
   * DB_POOL_DEFAULTS.
   */
  maxIdleSeconds?: number;
  maxLifetimeSeconds?: number;
}

/** SPEC-key-vault A15 defaults, below TiDB Starter's 340 s idle and 30 min limits. */
export const DB_POOL_DEFAULTS = {
  maxIdleSeconds: 240,
  maxLifetimeSeconds: 1500,
} as const;

export interface VaultConfig {
  db: VaultDbConfig;
  masterKeys: MasterKeyRing;
  inactivityDays: number;
}

const DATABASE_NAME = /^[A-Za-z0-9_$-]{1,64}$/;
const MASTER_KEYS_PREFIX = "VAULT_MASTER_KEYS ";

function intInRange(min: number, max: number) {
  const message = `must be an integer from ${min} to ${max}`;
  return z
    .string()
    .regex(/^\d+$/, { error: message })
    .transform(Number)
    .refine((n) => n >= min && n <= max, { error: message });
}

const DbUrl = z.string({ error: "is required" }).transform((value, ctx) => {
  const fail = (message: string) => {
    ctx.addIssue({ code: "custom", message });
    return z.NEVER;
  };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail("must be a URL like mysql://user:pass@host:3306/dbname");
  }
  if (url.protocol !== "mysql:") return fail("must use the mysql:// scheme");
  if (url.search || url.hash) {
    return fail(
      "must not contain query parameters or a fragment (use VAULT_DB_TLS*)",
    );
  }
  if (!url.hostname) return fail("must include a host");
  const database = url.pathname.replace(/^\//, "");
  if (!DATABASE_NAME.test(database)) {
    return fail("must end with a database name, e.g. /xbit_vault");
  }
  let user: string;
  let password: string;
  try {
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    return fail("has invalid percent-encoding in the user or password");
  }
  if (!user) return fail("must include a user");
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user,
    password,
    database,
  };
});

const CaPath = z.string().transform((path, ctx) => {
  let pem: Buffer;
  try {
    if (!statSync(path).isFile()) throw new Error("not a file");
    pem = readFileSync(path);
  } catch {
    ctx.addIssue({ code: "custom", message: "must be a readable file" });
    return z.NEVER;
  }
  if (!pem.includes("-----BEGIN CERTIFICATE-----")) {
    ctx.addIssue({
      code: "custom",
      message: "must contain a PEM certificate",
    });
    return z.NEVER;
  }
  return pem;
});

const MasterKeys = z
  .string({ error: "is required" })
  .transform((value, ctx) => {
    try {
      return parseMasterKeyRing(value);
    } catch (err) {
      if (!(err instanceof VaultInputError)) throw err;
      // parseMasterKeyRing's fixed messages already start with the var name.
      ctx.addIssue({
        code: "custom",
        message: err.message.startsWith(MASTER_KEYS_PREFIX)
          ? err.message.slice(MASTER_KEYS_PREFIX.length)
          : "is invalid",
      });
      return z.NEVER;
    }
  });

const dbFields = {
  VAULT_DB_URL: DbUrl,
  VAULT_DB_TLS: z
    .enum(["required", "off"], { error: "must be 'required' or 'off'" })
    .optional(),
  VAULT_DB_TLS_CA: CaPath.optional(),
  VAULT_DB_POOL_SIZE: intInRange(1, 1000).optional(),
};

function checkTlsCombination(
  env: { VAULT_DB_TLS?: "required" | "off"; VAULT_DB_TLS_CA?: Buffer },
  ctx: z.RefinementCtx,
) {
  if (env.VAULT_DB_TLS === "off" && env.VAULT_DB_TLS_CA) {
    ctx.addIssue({
      code: "custom",
      path: ["VAULT_DB_TLS_CA"],
      message: "must not be set when VAULT_DB_TLS is off",
    });
  }
}

const inactivityField = {
  VAULT_INACTIVITY_DAYS: intInRange(1, 3650).optional(),
};

/** A15: read by the server, vault:purge-inactive and vault:rekey, not db:migrate. */
const poolFields = {
  VAULT_DB_MAX_IDLE_SECONDS: intInRange(1, 86_400).optional(),
  VAULT_DB_MAX_LIFETIME_SECONDS: intInRange(60, 86_400).optional(),
};

const DbEnvSchema = z.object(dbFields).superRefine(checkTlsCombination);

const PurgeEnvSchema = z
  .object({ ...dbFields, ...poolFields, ...inactivityField })
  .superRefine(checkTlsCombination);

const EnvSchema = z
  .object({
    ...dbFields,
    ...poolFields,
    VAULT_MASTER_KEYS: MasterKeys,
    ...inactivityField,
  })
  .superRefine(checkTlsCombination);

function parseOrThrow<T>(
  schema: z.ZodType<T>,
  env: Record<string, string | undefined>,
): T {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `  - ${String(issue.path[0])} ${issue.message}`,
    );
    throw new ConfigError(
      `Invalid vault configuration:\n${problems.join("\n")}`,
    );
  }
  return parsed.data;
}

type PoolEnv = {
  VAULT_DB_MAX_IDLE_SECONDS?: number | undefined;
  VAULT_DB_MAX_LIFETIME_SECONDS?: number | undefined;
};

/** The DB settings plus A13's limits, for the long-lived pool. */
function toPoolDbConfig(
  e: z.infer<typeof DbEnvSchema> & PoolEnv,
): VaultDbConfig {
  const db = toDbConfig(e);
  db.maxIdleSeconds =
    e.VAULT_DB_MAX_IDLE_SECONDS ?? DB_POOL_DEFAULTS.maxIdleSeconds;
  db.maxLifetimeSeconds =
    e.VAULT_DB_MAX_LIFETIME_SECONDS ?? DB_POOL_DEFAULTS.maxLifetimeSeconds;
  return db;
}

function toDbConfig(e: z.infer<typeof DbEnvSchema>): VaultDbConfig {
  const tls: VaultDbTls =
    e.VAULT_DB_TLS === "off"
      ? { mode: "off" }
      : e.VAULT_DB_TLS_CA
        ? { mode: "required", ca: e.VAULT_DB_TLS_CA }
        : { mode: "required" };
  return redactPassword({
    ...e.VAULT_DB_URL,
    tls,
    poolSize: e.VAULT_DB_POOL_SIZE ?? 10,
  });
}

/** Everything the vault needs at runtime. */
export function loadVaultConfig(
  env: Record<string, string | undefined> = process.env,
): VaultConfig {
  const e = parseOrThrow(EnvSchema, env);
  return {
    db: toPoolDbConfig(e),
    masterKeys: e.VAULT_MASTER_KEYS,
    inactivityDays: e.VAULT_INACTIVITY_DAYS ?? 180,
  };
}

/** For vault:purge-inactive: DB settings and inactivity days, never the master keys. */
export function loadVaultPurgeConfig(
  env: Record<string, string | undefined> = process.env,
): { db: VaultDbConfig; inactivityDays: number } {
  const e = parseOrThrow(PurgeEnvSchema, env);
  return {
    db: toPoolDbConfig(e),
    inactivityDays: e.VAULT_INACTIVITY_DAYS ?? 180,
  };
}

/** Only the VAULT_DB_* settings, for db:migrate, which never needs the master keys. */
export function loadVaultDbConfig(
  env: Record<string, string | undefined> = process.env,
): VaultDbConfig {
  return toDbConfig(parseOrThrow(DbEnvSchema, env));
}

/**
 * Make the DB settings safe to log: JSON, util.inspect and String() show
 * `password: "[redacted]"`. The helpers are non-enumerable, so `db.password`
 * and spreads still carry the real value for the driver. A spread copy loses
 * the redaction, so pass `db` itself around, not copies.
 */
function redactPassword(db: VaultDbConfig): VaultDbConfig {
  const safe = () => ({ ...db, password: "[redacted]" });
  return Object.defineProperties(db, {
    toJSON: { value: safe },
    toString: { value: () => JSON.stringify(safe()) },
    [Symbol.for("nodejs.util.inspect.custom")]: { value: safe },
  });
}
