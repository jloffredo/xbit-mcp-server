import express, { type RequestHandler } from "express";
import { z } from "zod";
import { sendPortalError } from "./errors.js";

/**
 * P7 order: content type, then size and parse, then schema. A body that
 * isn't `application/json` (a charset parameter is fine) gets 415 before
 * anything reads it, so an oversized text/plain body is a 415, not a 413.
 */
export const requireJson: RequestHandler = (req, res, next) => {
  if (req.is("application/json") !== "application/json") {
    sendPortalError(res, "unsupported_media");
    return;
  }
  next();
};

/**
 * 413 `entity.too.large` / 400 `entity.parse.failed`, mapped by
 * portalErrorHandler. `strict: false` so that valid JSON which isn't an
 * object (`null`, `5`) reaches the schema and gets invalid_request (P7),
 * not malformed_json; the schema rejects every non-object.
 */
export const jsonBody = express.json({
  limit: "4kb",
  strict: false,
  type: "application/json",
});

/** Visible ASCII only, after trimming; the same rule portal-ui checks (P7). */
const API_KEY = /^[!-~]{1,1024}$/;

const bodySchema = z.strictObject({
  apiKey: z.string().trim().regex(API_KEY),
});

/**
 * P7, P8: the body is exactly `{ apiKey }`, and that is the only place a
 * key is read from. The query string, headers and cookies are never looked
 * at. zod's issues (which can quote the input) are never forwarded. The
 * trimmed key is left in res.locals.apiKey.
 */
export const parseBody: RequestHandler = (req, res, next) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) {
    sendPortalError(res, "invalid_request");
    return;
  }
  res.locals.apiKey = parsed.data.apiKey;
  next();
};
