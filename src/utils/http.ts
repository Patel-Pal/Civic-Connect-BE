import type { Request, RequestHandler } from "express";
import { validationResult } from "express-validator";
import { ApiError } from "./apiError.js";

/** Runs an action after validation and wraps its result as `{ success, data }`. */
export function wrap(
  action: (req: Request) => Promise<unknown>,
  status = 200,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const [error] = validationResult(req).array({ onlyFirstError: true });
      if (error) {
        const field = error.type === "field" ? error.path : "request";
        throw new ApiError(
          400,
          error.msg && error.msg !== "Invalid value" ? String(error.msg) : "Check your " + field,
        );
      }
      const data = await action(req);
      res.status(status).json({ success: true, data: data ?? {} });
    } catch (err) {
      next(err);
    }
  };
}

/** Absolute base URL used when returning links to uploaded files. */
export function baseUrl(req: Request, configured?: string): string {
  return (configured || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
