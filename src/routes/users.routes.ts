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
