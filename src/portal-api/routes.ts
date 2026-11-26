import type { RequestHandler } from "express";
import { setApiLogFields } from "../http/request-log.js";
import type { KeyVault } from "../vault/index.js";
import { sendOk } from "./errors.js";
import type { VerifiedUser } from "./verify-key.js";

export interface RouteDeps {
  /** Throws PortalError; bound to the DCM settings by the router. */
  verifyKey: (apiKey: string) => Promise<VerifiedUser>;
  vault: Pick<KeyVault, "upsertKey">;
  publicBaseUrl: string;
}

/** The key parseBody left in res.locals; nothing else reads it. */
function apiKeyOf(locals: Record<string, unknown>): string {
  return locals.apiKey as string;
}

/** POST /api/v1/registration: register, or replace the stored key (P1, P2). */
export function registrationRoute(deps: RouteDeps): RequestHandler {
  return async (_req, res, next) => {
    try {
      const user = await deps.verifyKey(apiKeyOf(res.locals));
      setApiLogFields(res, { dcmUserId: user.dcmUserId });
      const result = await deps.vault.upsertKey(
        user.dcmUserId,
        apiKeyOf(res.locals),
      );
      if (result.status === "created") {
        sendOk(res, 201, {
          status: "created",
          ...user,
          mcpUrl: `${deps.publicBaseUrl}/mcp/${result.token}`,
        });
        return;
      }
      sendOk(res, 200, { status: "updated", ...user });
    } catch (err) {
      next(err);
    }
  };
}
