import { z } from "zod";
import { DcmClient, DcmHttpError } from "../dcm-client.js";
import { PortalError } from "./errors.js";

export interface VerifyKeyDcm {
  baseUrl: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export interface VerifiedUser {
  dcmUserId: number;
  username: string;
}

/** The only fields read from /me; everything else is stripped (assumption 6). */
const userSchema = z.object({
  id: z.number().int().positive(),
  username: z.string().min(1),
  active: z.boolean().optional(),
});

/**
 * P6: checks a submitted DCM key with GET /api/v1/me and returns who it
 * belongs to. Throws PortalError with key_rejected, account_inactive or
 * dcm_unavailable. The key is only ever passed to DcmClient as a header.
 */
export async function verifyKey(
  dcm: VerifyKeyDcm,
  apiKey: string,
): Promise<VerifiedUser> {
  const client = new DcmClient({
    baseUrl: dcm.baseUrl,
    apiKey,
    timeoutMs: dcm.timeoutMs,
    ...(dcm.fetch && { fetch: dcm.fetch }),
  });

  let body: unknown;
  try {
    body = await client.get("/api/v1/me");
  } catch (err) {
    const rejected =
      err instanceof DcmHttpError && (err.status === 401 || err.status === 403);
    throw new PortalError(rejected ? "key_rejected" : "dcm_unavailable");
  }

  const user = parseUser(body);
  if (user === undefined) throw new PortalError("dcm_unavailable");
  if (user.active === false) throw new PortalError("account_inactive");
  return { dcmUserId: user.id, username: user.username };
}

/** Assumption 8: a UserResponse at the top level, or under `data`. */
function parseUser(body: unknown) {
  const top = userSchema.safeParse(body);
  if (top.success) return top.data;
  if (typeof body === "object" && body !== null && "data" in body) {
    const inner = userSchema.safeParse(body.data);
    if (inner.success) return inner.data;
  }
  return undefined;
}
