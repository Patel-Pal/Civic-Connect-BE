import { Router } from "express";
import { body, matchedData, param, query } from "express-validator";
import { requireAuth } from "../middleware/auth.js";
import { MAX_RADIUS_METERS, MIN_RADIUS_METERS } from "../models/AlertPlace.js";
import {
  createPlace,
  deletePlace,
  listAlerts,
  listPlaces,
  markAllRead,
  markRead,
  unreadCount,
  updatePlace,
} from "../services/alert.service.js";
import { wrap } from "../utils/http.js";

const objectId = param("id").isMongoId().withMessage("Check the id");

export const alertsRouter = Router();
alertsRouter.use(requireAuth);

alertsRouter.get(
  "/",
  query("unreadOnly").optional().isBoolean().toBoolean(),
  query("page").optional().isInt({ min: 1, max: 10000 }).toInt(),
  query("limit").optional().isInt({ min: 1, max: 100 }).toInt(),
  wrap(async req => {
    const q = matchedData(req, { locations: ["query"] });
    return listAlerts(req.userId!, q.unreadOnly === true, q.page ?? 1, q.limit ?? 50);
  }),
);
alertsRouter.get("/unread-count", wrap(req => unreadCount(req.userId!)));
alertsRouter.post("/read-all", wrap(req => markAllRead(req.userId!)));
alertsRouter.patch("/:id/read", objectId, wrap(req => markRead(req.userId!, req.params.id as string)));

export const alertPlacesRouter = Router();
alertPlacesRouter.use(requireAuth);

const label = (optional: boolean) => {
  const chain = body("label");
  return (optional ? chain.optional() : chain).isString().trim().isLength({ min: 1, max: 40 })
    .withMessage("Enter a place label (40 characters maximum)");
};
const radius = body("radiusMeters")
  .optional()
  .isInt({ min: MIN_RADIUS_METERS, max: MAX_RADIUS_METERS })
  .withMessage(`Radius must be ${MIN_RADIUS_METERS} to ${MAX_RADIUS_METERS} meters`)
  .toInt();
const area = body("areaSubtitle").optional({ values: "falsy" }).isString().trim().isLength({ max: 200 });

alertPlacesRouter.get("/", wrap(req => listPlaces(req.userId!)));
alertPlacesRouter.post(
  "/",
  label(false),
  area,
  body("latitude").isFloat({ min: -90, max: 90 }).toFloat().withMessage("Check the place location"),
  body("longitude").isFloat({ min: -180, max: 180 }).toFloat().withMessage("Check the place location"),
  radius,
  wrap(req => createPlace(req.userId!, matchedData(req, { locations: ["body"] }) as never), 201),
);
alertPlacesRouter.patch(
  "/:id",
  objectId,
  label(true),
  area,
  body("latitude").optional().isFloat({ min: -90, max: 90 }).toFloat(),
  body("longitude").optional().isFloat({ min: -180, max: 180 }).toFloat(),
  radius,
  wrap(req => updatePlace(req.userId!, req.params.id as string, matchedData(req, { locations: ["body"] }))),
);
alertPlacesRouter.delete("/:id", objectId, wrap(req => deletePlace(req.userId!, req.params.id as string)));
