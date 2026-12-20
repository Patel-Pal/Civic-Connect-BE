import {community,dimensions,postEntry,rateImpact,react} from '../services/community.js';
import { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import { body, matchedData, param, query } from "express-validator";
import { env } from "../config/env.js";
import { optionalAuth, requireAuth, requireRole } from "../middleware/auth.js";
import {
  observe, reopen,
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
import { normalizeCategory, normalizeSeverity, normalizeStatus, type Severity } from "../utils/categories.js";

/** Parses "high" or "high,critical" into a list of severities, or null if any value is unknown. */
function parseSeverities(value: unknown): Severity[] | null {
  const parts = String(value ?? "").split(",").map(s => s.trim()).filter(Boolean);
  const parsed = parts.map(normalizeSeverity);
  return parts.length && parsed.every(Boolean) ? (parsed as Severity[]) : null;
}

const severityField = () => body("severity")
  .optional({ values: "null" })
  .custom(v => normalizeSeverity(v) !== null)
  .withMessage("Severity must be low, moderate, high or critical");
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
  query("duplicateCheck").optional().isIn(["true","false"]),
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
  query("reopened").optional().isBoolean().toBoolean(),
  query("severity")
    .optional()
    .custom(v => v === "all" || parseSeverities(v) !== null)
    .withMessage("Unknown severity"),
  query("page").optional().isInt({ min: 1, max: 10000 }).toInt(),
  query("limit").optional().isInt({ min: 1, max: 100 }).toInt(),
  wrap(async req => {
    const q = matchedData(req, { locations: ["query"] });
    if ((q.lat === undefined) !== (q.lng === undefined)) {
      throw new ApiError(400, "Send both lat and lng");
    }
    if (q.duplicateCheck === "true") {
      if (q.lat === undefined) throw new ApiError(400, "Select an incident location");
      return listIssues({
        lat: q.lat, lng: q.lng, radius: 100, duplicateCheck: true,
        sort: "nearest", page: q.page ?? 1, limit: q.limit ?? 50,
      }, viewerOf(req));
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
        severities: q.severity && q.severity !== "all" ? parseSeverities(q.severity)! : undefined,
        reopened: q.reopened === true,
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
  severityField(),
  body("dangerToLife").optional().isBoolean({ strict: true }).withMessage("dangerToLife must be true or false"),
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
      severity: b.severity ? normalizeSeverity(b.severity)! : undefined,
      dangerToLife: b.dangerToLife === true,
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
  severityField(),
  body("note").optional({ values: "falsy" }).isString().trim().isLength({ max: 500 }),
  wrap(async req => {
    const b = matchedData(req, { locations: ["body"] });
    const issue = await changeStatus(req.params.id as string, req.userId!, normalizeStatus(b.status)!, b.note, b.team, b.imageUrl,
      b.severity ? normalizeSeverity(b.severity)! : undefined, true);
    return { issue: await serializeIssue(issue, viewerOf(req)) };
  }),
);

issuesRouter.put(
  "/:id/observation", requireAuth, issueRef,
  body("answer").isString().isIn(["present", "absent", "resolved", "unsure"]),
  body("round").isInt({ min: 0 }).toInt(),
  wrap(async req => {
    const { answer, round } = matchedData(req);
    const issue = await observe(req.params.id as string, req.userId!, answer, round);
    return { issue: await serializeIssue(issue, viewerOf(req)) };
  }),
);

issuesRouter.post('/:id/reopen',requireAuth,requireRole('citizen'),issueRef,
  body('round').isInt({min:0}).toInt(),
  body('note').optional().isString().trim().isLength({max:500}),
  body('imageUrl').optional().isString().customSanitizer(value=>{
    try{return new URL(value,'http://placeholder.invalid').pathname;}catch{return 'invalid';}
  }),
  wrap(async req=>{
    const b=matchedData(req,{locations:['body']});
    const issue=await reopen(req.params.id as string,req.userId!,b.round,b.note??'',b.imageUrl);
    return {issue:await serializeIssue(issue,viewerOf(req))};
  }),
);

issuesRouter.get('/:id/community',requireAuth,issueRef,
  query('page').optional().isInt({min:1,max:10000}).toInt(),
  query('sort').optional().isIn(['newest','oldest']),
  wrap(async req=>community(String(req.params.id),viewerOf(req),req.query.sort==='oldest',Number(req.query.page??1))));
issuesRouter.put('/:id/impact',requireAuth,issueRef,
  body('choices').isArray({min:1,max:4}),body('choices.*').isString().isIn(dimensions),
  wrap(async req=>rateImpact(String(req.params.id),req.userId!,matchedData(req).choices)));
for(const kind of ['comments','updates']){
  issuesRouter.post('/:id/'+kind,requireAuth,issueRef,
    body('text').optional().isString().trim().isLength({max:500}),photoField(),
    wrap(async req=>{
      const data=matchedData(req);
      return postEntry(String(req.params.id),req.userId!,data.text??'',data.imageUrl,kind==='updates');
    },201));
}
const commentId=param('commentId').isMongoId();
for(const action of ['like','unlike','delete'] as const){
  const path='/:id/comments/:commentId'+(action==='delete'?'':'/like');
  issuesRouter[action==='like'?'put':'delete'](path,requireAuth,issueRef,commentId,
    wrap(async req=>react(String(req.params.id),req.userId!,String(req.params.commentId),action)));
}
