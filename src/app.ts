import cors from "cors";
import express from "express";
import morgan from "morgan";
import { env } from "./config/env.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { alertPlacesRouter, alertsRouter } from "./routes/alerts.routes.js";
import { authRouter } from "./routes/auth.routes.js";
import { healthRouter } from "./routes/health.routes.js";
import { issuesRouter } from "./routes/issues.routes.js";
import { metaRouter } from "./routes/meta.routes.js";
import { uploadsRouter } from "./routes/uploads.routes.js";
import { usersRouter } from "./routes/users.routes.js";

/** Builds the Express app. The database connection is opened by the caller. */
export function createApp() {
  const app = express();
  app.use(
    cors({
      origin: env.corsOrigin === "*" ? true : env.corsOrigin.split(","),
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "1mb" }));
  if (process.env.NODE_ENV !== "test") app.use(morgan("dev"));

  app.use("/health", healthRouter);
  app.use(
    "/uploads",
    express.static(env.uploadDir, {
      index: false,
      dotfiles: "deny",
      setHeaders: res => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      },
    }),
  );
  // Read-only fallback for the Surat examples when local uploads are ephemeral.
  app.use("/uploads", express.static("demo/surat", { index: false, dotfiles: "deny" }));
  app.use("/demo/credits", (_req, res) => {
    res.type("text/plain").sendFile("demo/CREDITS.md", { root: process.cwd() });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/issues", issuesRouter);
  app.use("/api/users", usersRouter);
  app.use("/api/alerts", alertsRouter);
  app.use("/api/alert-places", alertPlacesRouter);
  app.use("/api/uploads", uploadsRouter);
  app.use("/api/meta", metaRouter);

  app.use((_req, res) => {
    res.status(404).json({ success: false, error: "Not found" });
  });
  app.use(errorHandler);
  return app;
}
