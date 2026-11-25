import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { DcmHttpError, DcmNetworkError, type Query } from "../dcm-client.js";

export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const MAX_TEXT_LENGTH = 100_000;

/** Pagination inputs for list tools, with a configurable default page size. */
export function paginationShapeWith(defaultLength: number) {
  return {
    start: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe("Zero-based index of the first item to return."),
    length: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(defaultLength)
      .describe(`Number of items to return (1-100, default ${defaultLength}).`),
    sortBy: z
      .string()
      .min(1)
      .optional()
      .describe("Field to sort by. DCM defaults to id."),
    sortDirection: z.enum(["asc", "desc"]).optional(),
  };
}

/** Pagination inputs shared by record list tools (default page size 25). */
export const paginationShape = paginationShapeWith(25);

/** Numeric DCM record id. */
export const idSchema = z.number().int().positive();

/** DCM's internal case id: always an integer, never the case number. */
export const caseIdSchema = idSchema.describe(
  "Numeric DCM case id (not the case number). If you only have a case number, resolve it with xbit_find_case_by_number first.",
);

export const fullResponseSchema = z
  .boolean()
  .optional()
  .describe("Ask DCM for the full record (full-response=true).");

export interface Pagination {
  start: number;
  length: number;
  sortBy?: string | undefined;
  sortDirection?: "asc" | "desc" | undefined;
}

export function paginationQuery(p: Pagination): Query {
  return {
    start: p.start,
    length: p.length,
    "sort-by": p.sortBy,
    "sort-direction": p.sortDirection,
  };
}

export interface ResultContext {
  /** What was looked up, e.g. "evidence item". Used in 404 messages. */
  entity?: string;
  /** How it was looked up, e.g. "id 5". Used in 404 messages. */
  ref?: string;
  /** Replace the default message for specific HTTP statuses. */
  overrides?: Partial<Record<number, string>>;
}

/** Runs a DCM call and turns its outcome into an MCP tool result. */
export async function toResult(
  fn: () => Promise<unknown>,
  ctx: ResultContext = {},
): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: render(await fn()) }] };
  } catch (err) {
    return errorResult(describeError(err, ctx));
  }
}

export function errorResult(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function render(data: unknown): string {
  const text =
    typeof data === "string" ? data : (JSON.stringify(data, null, 2) ?? "null");
  if (text.length <= MAX_TEXT_LENGTH) return text;
  return (
    `${text.slice(0, MAX_TEXT_LENGTH)}\n\n` +
    `[Truncated: response was ${text.length} characters; showing the first ` +
    `${MAX_TEXT_LENGTH}. Request a smaller \`length\` or a higher \`start\` ` +
    `to page through results.]`
  );
}

function describeError(err: unknown, ctx: ResultContext): string {
  if (err instanceof DcmHttpError) {
    const override = ctx.overrides?.[err.status];
    if (override) return override;
    switch (err.status) {
      case 401:
        return (
          err.unauthorizedMessage ??
          "DCM rejected the API key (401). Check DCM_API_KEY."
        );
      case 403:
        return "Your DCM user lacks permission for this record (403).";
      case 404:
        return ctx.entity && ctx.ref
          ? `No ${ctx.entity} with ${ctx.ref} found (404).`
          : `Nothing found at GET ${err.path} (404).`;
    }
    return err.status >= 500
      ? `DCM server error (HTTP ${err.status}) for GET ${err.path}. Try again later.`
      : `DCM rejected the request (HTTP ${err.status}) for GET ${err.path}.`;
  }
  if (err instanceof DcmNetworkError) {
    return err.timedOut
      ? `DCM request timed out for GET ${err.path}. Try again, or raise DCM_TIMEOUT_MS.`
      : `Could not reach DCM for GET ${err.path}. Check DCM_BASE_URL and network access.`;
  }
  return "Unexpected error while calling DCM.";
}
