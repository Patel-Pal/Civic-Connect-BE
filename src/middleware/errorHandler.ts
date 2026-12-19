import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../utils/apiError.js";

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof ApiError) {
    res.status(err.statusCode).json({
      success: false,
      error: err.message,
      details: err.details,
    });
    return;
  }

  if ((err as {code?: number})?.code === 11000) {
    const email = "email" in ((err as {keyPattern?: object}).keyPattern ?? {});
    res.status(409).json({ success: false, error: email ? "Email already registered" : "Already exists" });
    return;
  }
  if (err instanceof SyntaxError) {
    res.status(400).json({ error: "Invalid JSON" });
    return;
  }
  console.error("Request failed", err instanceof Error ? err.name : "Unknown error");
  res.status(500).json({
    success: false,
    error: "Internal server error",
  });
}