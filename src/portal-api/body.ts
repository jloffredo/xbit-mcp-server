import type { RequestHandler } from "express";
import { sendPortalError } from "./errors.js";

/**
 * P7, minimal for now: the body must be an object with a string `apiKey`.
 * Task 4 adds the full schema, the content-type check and P8. The key is
 * left in res.locals.apiKey, trimmed.
 */
export const parseBody: RequestHandler = (req, res, next) => {
  const body: unknown = req.body;
  const apiKey =
    typeof body === "object" && body !== null && "apiKey" in body
      ? body.apiKey
      : undefined;
  if (typeof apiKey !== "string" || apiKey.trim() === "") {
    sendPortalError(res, "invalid_request");
    return;
  }
  res.locals.apiKey = apiKey.trim();
  next();
};
