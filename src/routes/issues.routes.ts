import { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import { body, matchedData, param, query } from "express-validator";
import { env } from "../config/env.js";
import { optionalAuth, requireAuth, requireRole } from "../middleware/auth.js";
import {
  observe,
  changeStatus,
  createIssue,
  findIssue,
  listIssues,
  serializeIssue,
  setFollow,
  setSupport,
  UPLOAD_PATH,
  type Viewer,
} from "../services/issue.service.js";
import { ApiError } from "../utils/apiError.js";
import { normalizeCategory, normalizeStatus } from "../utils/categories.js";
import { baseUrl, wrap } from "../utils/http.js";

const photoField = () => body("imageUrl")
    .optional({ values: "null" })
    .isString()
    .customSanitizer(v => {
      try {
        return new URL(v, "http://placeholder.invalid").pathname;
      } catch {
        return "";
      }
    })
    .custom(v => UPLOAD_PATH.test(v))
    .withMessage("Upload the photo first and send the returned imageUrl");

export const issuesRouter = Router();

export function viewerOf(req: Request): Viewer {
  return { userId: req.userId, base: baseUrl(req, env.publicBaseUrl) };
}

/** Accepts "24h", "7d", "30d" or an ISO date and returns the cut-off time. */
function parseSince(value: unknown): Date | null {
  const text = String(value ?? "");
  const relative = /^(\d{1,4})([hd])$/.exec(text);
  if (relative) {
    const unit = relative[2] === "h" ? 3600000 : 86400000;
    return new Date(Date.now() - Number(relative[1]) * unit);
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

const issueRef = param("id").matches(/^([a-f0-9]{24}|CC-\d+)$/i).withMessage("Check the issue id");

const createLimit = rateLimit({
  windowMs: 3600000,
  limit: 20,
  message: { success: false, error: "You are reporting too fast. Try again later." },
  keyGenerator: req => req.userId ?? "anonymous",
});

issuesRouter.get(
  "/",
  optionalAuth,
  query("lat").optional().isFloat({ min: -90, max: 90 }).toFloat(),
  query("lng").optional().isFloat({ min: -180, max: 180 }).toFloat(),
  query("radius").optional().isInt({ min: 100, max: 200000 }).toInt(),
  query("category")
    .optional()
    .custom(v => v === "all" || normalizeCategory(v) !== null)
    .withMessage("Unknown category"),
  query("status")
    .optional()
    .custom(v => v === "all" || normalizeStatus(v) !== null)
    .withMessage("Unknown status"),
  query("since").optional().custom(v => parseSince(v) !== null).withMessage("Check your since filter"),
  query("q").optional().isString().trim().isLength({ max: 100 }),
  query("sort").optional().isIn(["nearest", "newest", "support", "relevant"]),
  query("page").optional().isInt({ min: 1, max: 10000 }).toInt(),
  query("limit").optional().isInt({ min: 1, max: 100 }).toInt(),
  wrap(async req => {
    const q = matchedData(req, { locations: ["query"] });
    if ((q.lat === undefined) !== (q.lng === undefined)) {
      throw new ApiError(400, "Send both lat and lng");
    }
    return listIssues(
      {
        lat: q.lat,
        lng: q.lng,
        radius: q.radius ?? 50000,
        category: q.category && q.category !== "all" ? normalizeCategory(q.category)! : undefined,
        status: q.status && q.status !== "all" ? normalizeStatus(q.status)! : undefined,
        since: q.since ? parseSince(q.since)! : undefined,
        q: q.q || undefined,
        sort: q.sort ?? "nearest",
        page: q.page ?? 1,
        limit: q.limit ?? 50,
      },
      viewerOf(req),
    );
  }),
);

issuesRouter.get(
  "/:id",
  optionalAuth,
  issueRef,
  wrap(async req => ({ issue: await serializeIssue(await findIssue(req.params.id as string), viewerOf(req)) })),
);

issuesRouter.post(
  "/",
  requireAuth,
  createLimit,
  body("title").isString().trim().isLength({ min: 1, max: 120 }).withMessage("Enter a title (120 characters maximum)"),
  body("description").optional({ values: "falsy" }).isString().trim().isLength({ max: 2000 })
    .withMessage("Description is too long (2000 characters maximum)"),
  body("category").custom(v => normalizeCategory(v) !== null).withMessage("Choose a valid category"),
  body("latitude").isFloat({ min: -90, max: 90 }).toFloat().withMessage("Check the location"),
  body("longitude").isFloat({ min: -180, max: 180 }).toFloat().withMessage("Check the location"),
  body("locationLabel").optional({ values: "falsy" }).isString().trim().isLength({ max: 300 }),
  photoField(),
  wrap(async req => {
    const b = matchedData(req, { locations: ["body"] });
    const issue = await createIssue({
      title: b.title,
      description: b.description,
      category: normalizeCategory(b.category)!,
      latitude: b.latitude,
      longitude: b.longitude,
      address: b.locationLabel,
      imageUrl: b.imageUrl || undefined,
      reporterId: req.userId!,
    });
    await setFollow(String(issue._id), req.userId!, true);
    return await serializeIssue(issue, viewerOf(req));
  }, 201),
);

for (const [action, on] of [["support", true], ["follow", true]] as const) {
  const apply = action === "support" ? setSupport : setFollow;
  issuesRouter.post(
    `/:id/${action}`,
    requireAuth,
    issueRef,
    wrap(async req => ({ issue: await serializeIssue(await apply(req.params.id as string, req.userId!, on), viewerOf(req)) })),
  );
  issuesRouter.delete(
    `/:id/${action}`,
    requireAuth,
    issueRef,
    wrap(async req => ({ issue: await serializeIssue(await apply(req.params.id as string, req.userId!, false), viewerOf(req)) })),
  );
}

issuesRouter.patch(
  "/:id/status",
  requireAuth,
  requireRole("officer", "moderator"),
  issueRef,
  body("status").custom(v => normalizeStatus(v) !== null).withMessage("Choose a valid status"),
  photoField(),
  body("team").optional().isString().trim().isLength({ min: 1, max: 100 }),
  body("note").optional({ values: "falsy" }).isString().trim().isLength({ max: 500 }),
  wrap(async req => {
    const b = matchedData(req, { locations: ["body"] });
    const issue = await changeStatus(req.params.id as string, req.userId!, normalizeStatus(b.status)!, b.note, b.team, b.imageUrl);
    return { issue: await serializeIssue(issue, viewerOf(req)) };
  }),
);

issuesRouter.put(
  "/:id/observation", requireAuth, issueRef,
  body("answer").isString().isIn(["present", "absent", "fixed", "still_there", "unsure"]),
  body("round").isInt({ min: 0 }).toInt(),
  wrap(async req => {
    const { answer, round } = matchedData(req);
    const issue = await observe(req.params.id as string, req.userId!, answer, round);
    return { issue: await serializeIssue(issue, viewerOf(req)) };
  }),
);
