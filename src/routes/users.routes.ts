import { AlertSettings } from "../models/AlertSettings.js";
import { ApiError } from "../utils/apiError.js";
import { Router } from "express";
import { body, matchedData, query } from "express-validator";
import { requireAuth } from "../middleware/auth.js";
import { toPublicUser, User } from "../models/User.js";
import { listFollowedIssues, listMyIssues } from "../services/issue.service.js";
import { wrap } from "../utils/http.js";
import { viewerOf } from "./issues.routes.js";

export const usersRouter = Router();
usersRouter.use(requireAuth);

usersRouter.get(
  "/me/issues",
  query("page").optional().isInt({ min: 1, max: 10000 }).toInt(),
  query("limit").optional().isInt({ min: 1, max: 100 }).toInt(),
  wrap(async req => {
    const q = matchedData(req, { locations: ["query"] });
    return listMyIssues(viewerOf(req), q.page ?? 1, q.limit ?? 50);
  }),
);

usersRouter.get(
  "/me/followed-issues",
  query("lat").optional().isFloat({ min: -90, max: 90 }).toFloat(),
  query("lng").optional().isFloat({ min: -180, max: 180 }).toFloat(),
  wrap(async req => {
    const q = matchedData(req, { locations: ["query"] });
    return listFollowedIssues(viewerOf(req), q.lat, q.lng);
  }),
);

usersRouter.patch(
  "/me",
  body("name").optional().isString().trim().isLength({ min: 2, max: 120 }).withMessage("Enter your name (2 to 120 characters)"),
  body("phone")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .matches(/^\+?[0-9 ()-]{7,20}$/)
    .withMessage("Check your phone number"),
  wrap(async req => {
    const b = matchedData(req, { locations: ["body"] });
    const set: Record<string, string> = {};
    if (b.name !== undefined) set.name = b.name;
    if (b.phone !== undefined) set.phone = b.phone;
    const user = await User.findByIdAndUpdate(req.userId, { $set: set }, { new: true }).orFail();
    return { user: toPublicUser(user) };
  }),
);

async function settings(userId: string) {
  const p = await AlertSettings.findOne({ userId }).lean();
  return {
    near: p?.near ?? true, places: p?.places ?? true, updates: p?.updates ?? true,
    digest: p?.digest ?? false, radiusMeters: p?.radiusMeters ?? null,
    latitude: p?.location?.coordinates?.[1] ?? null,
    longitude: p?.location?.coordinates?.[0] ?? null,
  };
}

usersRouter.get("/me/alert-settings", wrap(req => settings(req.userId!)));
usersRouter.patch(
  "/me/alert-settings",
  ...["near", "places", "updates", "digest"].map(k =>
    body(k).optional().custom(v => typeof v === "boolean")),
  body("radiusMeters").optional().isInt({ min: 100, max: 5000 }).toInt(),
  body("latitude").optional().isFloat({ min: -90, max: 90 }).toFloat(),
  body("longitude").optional().isFloat({ min: -180, max: 180 }).toFloat(),
  body("clearLocation").optional().custom(v => v === true),
  wrap(async req => {
    const { latitude, longitude, clearLocation, ...fields } = matchedData(req, { locations: ["body"] });
    if ((latitude === undefined) !== (longitude === undefined) || (clearLocation && latitude !== undefined))
      throw new ApiError(400, "Provide both coordinates or clear the location");
    if (latitude !== undefined) fields.location = { type: "Point", coordinates: [longitude, latitude] };
    if (!Object.keys(fields).length && !clearLocation) throw new ApiError(400, "No settings provided");
    await AlertSettings.updateOne({ userId: req.userId }, {
      $set: fields, ...(clearLocation && { $unset: { location: 1 } }),
    }, { upsert: true });
    return settings(req.userId!);
  }),
);
