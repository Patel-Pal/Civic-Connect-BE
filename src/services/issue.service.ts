import { AlertSettings } from "../models/AlertSettings.js";
import fs from "node:fs";
import path from "node:path";
import { type PipelineStage, Types } from "mongoose";
import { env } from "../config/env.js";
import { Alert } from "../models/Alert.js";
import { AlertPlace, MAX_RADIUS_METERS } from "../models/AlertPlace.js";
import { Issue, nextIssueCode, type IIssue } from "../models/Issue.js";
import { IssueFollow, IssueSupport } from "../models/IssueLinks.js";
import { User } from "../models/User.js";
import { ApiError } from "../utils/apiError.js";
import {
  CATEGORY_LABELS,
  STATUS_LABELS,
  type Category,
  type Status,
} from "../utils/categories.js";
import { escapeRegex } from "../utils/http.js";

export type IssueLean = IIssue & { _id: Types.ObjectId; distanceMeters?: number };

export interface Viewer {
  userId?: string;
  base: string;
}

export const UPLOAD_PATH = /^\/uploads\/[A-Za-z0-9-]+\.(jpg|png|webp)$/;

function toObjectId(id: string): Types.ObjectId {
  return new Types.ObjectId(id);
}

/** Great-circle distance in meters. */
export function haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(a));
}

async function viewerFlags(viewer: Viewer, issues: IssueLean[]) {
  const supported = new Set<string>();
  const followed = new Set<string>();
  if (!viewer.userId || !issues.length) return { supported, followed };
  const userId = toObjectId(viewer.userId);
  const issueId = { $in: issues.map(i => i._id) };
  const [s, f] = await Promise.all([
    IssueSupport.find({ userId, issueId }).select("issueId").lean(),
    IssueFollow.find({ userId, issueId }).select("issueId").lean(),
  ]);
  s.forEach(x => supported.add(String(x.issueId)));
  f.forEach(x => followed.add(String(x.issueId)));
  return { supported, followed };
}

export async function serializeIssues(issues: IssueLean[], viewer: Viewer) {
  const { supported, followed } = await viewerFlags(viewer, issues);
  return issues.map(i => {
    const id = String(i._id);
    return {
      id,
      code: i.code,
      team: i.team ?? null,
      round: i.round ?? 0,
      myObservation: viewer.userId ? i.votes?.[observationKey(i, viewer.userId)] ?? null : null,
      confirmedCount: countVotes(i, "present"),
      absentCount: countVotes(i, "absent"),
      needsReview: !!i.reviewFlaggedAt,
      title: i.title,
      description: i.description,
      address: i.address,
      category: i.category,
      status: i.status,
      latitude: i.location.coordinates[1],
      longitude: i.location.coordinates[0],
      reportedAt: i.createdAt,
      supporterCount: i.supporterCount,
      isSupported: supported.has(id),
      isSaved: followed.has(id),
      isMine: !!viewer.userId && viewer.userId === String(i.reporterId),
      imageUrl: i.imageUrl ? viewer.base + i.imageUrl : null,
      distanceMeters: i.distanceMeters === undefined ? null : Math.round(i.distanceMeters),
      history: [...i.history].reverse().map((h, index) => ({
        team: h.team ?? null,
        imageUrl: h.imageUrl ? viewer.base + h.imageUrl : null,
        title: h.title,
        description: h.description,
        status: h.status,
        at: h.at,
        isCurrent: index === 0,
      })),
    };
  });
}

export async function serializeIssue(issue: IssueLean, viewer: Viewer) {
  return (await serializeIssues([issue], viewer))[0];
}

/** Finds an issue by Mongo id or public tracking code such as CC-1001. */
export async function findIssue(ref: string): Promise<IssueLean> {
  const filter = Types.ObjectId.isValid(ref) && String(new Types.ObjectId(ref)) === ref
    ? { _id: ref }
    : { code: ref.toUpperCase() };
  const issue = await Issue.findOne(filter).lean<IssueLean>();
  if (!issue) throw new ApiError(404, "Issue not found");
  return issue;
}

export interface ListQuery {
  lat?: number;
  lng?: number;
  radius: number;
  category?: Category;
  status?: Status;
  since?: Date;
  q?: string;
  sort: "nearest" | "newest" | "support" | "relevant";
  page: number;
  limit: number;
}

export async function listIssues(query: ListQuery, viewer: Viewer) {
  const hasGeo = query.lat !== undefined && query.lng !== undefined;
  const match: Record<string, unknown> = {};
  if (query.category) match.category = query.category;
  if (query.status) match.status = query.status;
  if (query.since) match.createdAt = { $gte: query.since };
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q), "i");
    match.$or = [{ title: rx }, { address: rx }, { code: rx }, { category: { $in: Object.keys(CATEGORY_LABELS).filter(k => rx.test(CATEGORY_LABELS[k as Category]) || rx.test(k)) } }];
  }

  const pipeline: PipelineStage[] = [];
  if (hasGeo) {
    pipeline.push({
      $geoNear: {
        near: { type: "Point", coordinates: [query.lng!, query.lat!] },
        distanceField: "distanceMeters",
        spherical: true,
        maxDistance: query.radius,
        query: match,
      },
    });
  } else {
    pipeline.push({ $match: match });
  }
  pipeline.push({
    $addFields: {
      score: {
        $subtract: [
          { $multiply: ["$supporterCount", 100] },
          { $divide: [{ $ifNull: ["$distanceMeters", 0] }, 50] },
        ],
      },
    },
  });
  const sort: Record<string, 1 | -1> =
    query.sort === "support" ? { supporterCount: -1, createdAt: -1, _id: 1 } :
    query.sort === "nearest" && hasGeo
      ? { distanceMeters: 1, _id: 1 }
      : query.sort === "relevant"
        ? { score: -1, createdAt: -1, _id: 1 }
        : { createdAt: -1, _id: 1 };
  pipeline.push({ $sort: sort });
  pipeline.push({
    $facet: {
      items: [{ $skip: (query.page - 1) * query.limit }, { $limit: query.limit }],
      total: [{ $count: "n" }],
    },
  });

  const [result] = await Issue.aggregate<{ items: IssueLean[]; total: { n: number }[] }>(pipeline);
  const total = result?.total[0]?.n ?? 0;
  return {
    issues: await serializeIssues(result?.items ?? [], viewer),
    page: query.page,
    limit: query.limit,
    total,
    hasMore: query.page * query.limit < total,
  };
}

export async function listMyIssues(viewer: Viewer, page: number, limit: number) {
  const filter = { reporterId: toObjectId(viewer.userId!) };
  const [items, total] = await Promise.all([
    Issue.find(filter)
      .sort({ createdAt: -1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<IssueLean[]>(),
    Issue.countDocuments(filter),
  ]);
  return {
    issues: await serializeIssues(items, viewer),
    page,
    limit,
    total,
    hasMore: page * limit < total,
  };
}

export async function listFollowedIssues(viewer: Viewer, lat?: number, lng?: number) {
  const links = await IssueFollow.find({ userId: toObjectId(viewer.userId!) })
    .sort({ createdAt: -1 })
    .select("issueId")
    .lean();
  const issues = await Issue.find({ _id: { $in: links.map(l => l.issueId) } }).lean<IssueLean[]>();
  const order = new Map(links.map((l, index) => [String(l.issueId), index]));
  issues.sort((a, b) => order.get(String(a._id))! - order.get(String(b._id))!);
  if (lat !== undefined && lng !== undefined) {
    for (const i of issues) {
      i.distanceMeters = haversine(lat, lng, i.location.coordinates[1], i.location.coordinates[0]);
    }
  }
  return { issues: await serializeIssues(issues, viewer) };
}

export interface NewIssue {
  title: string;
  description?: string;
  category: Category;
  latitude: number;
  longitude: number;
  address?: string;
  imageUrl?: string;
  reporterId: string;
  /** Only used by the seed script to backdate demo data. */
  createdAt?: Date;
}

function validatePhoto(imageUrl?: string) {
  if (imageUrl) {
    if (!UPLOAD_PATH.test(imageUrl) || !fs.existsSync(path.join(env.uploadDir, path.basename(imageUrl)))) {
      throw new ApiError(400, "Photo not found. Upload it again.");
    }
  }
}

export async function createIssue(input: NewIssue): Promise<IssueLean> {
  validatePhoto(input.imageUrl);
  const at = input.createdAt ?? new Date();
  const doc = await Issue.create({
    code: await nextIssueCode(),
    title: input.title,
    description: input.description ?? "",
    category: input.category,
    address: input.address ?? "",
    location: { type: "Point", coordinates: [input.longitude, input.latitude] },
    imageUrl: input.imageUrl,
    reporterId: toObjectId(input.reporterId),
    history: [
      { title: "Reported", description: "Resident submitted a report", status: "open", at },
    ],
    createdAt: at,
  });
  const issue = doc.toObject() as IssueLean;
  await notifyIssue(issue, String(issue.reporterId), false);
  return issue;
}

async function notifyIssue(issue: IssueLean, actor: string, update: boolean) {
  await AlertSettings.init();
  const near: IIssue["location"] = { type: "Point", coordinates: [...issue.location.coordinates] };
  const geo = { $geoNear: { near, distanceField: "dist", spherical: true, maxDistance: MAX_RADIUS_METERS } };
  const [places, nearby, followers] = await Promise.all([
    AlertPlace.aggregate([geo]),
    AlertSettings.aggregate([geo, { $set: { radiusMeters: { $ifNull: ["$radiusMeters", 500] } } }, { $match: { near: true, $expr: { $lte: ["$dist", "$radiusMeters"] } } }]),
    update ? IssueFollow.find({ issueId: issue._id }).select("userId").lean() : [],
  ]);
  const recipients = new Map<string, Set<string>>();
  function add(id: Types.ObjectId, reason: string) {
    const key = String(id);
    if (!recipients.has(key)) recipients.set(key, new Set());
    recipients.get(key)!.add(reason);
  }
  nearby.forEach(p => add(p.userId, "Near you"));
  if (update) {
    followers.forEach(f => add(f.userId, "Following"));
    add(issue.reporterId, "Your report");
  }
  const ids = [...recipients.keys(), ...places.map(p => p.userId)];
  const settings = await AlertSettings.find({ userId: { $in: ids } }).lean();
  const prefs = new Map(settings.map(p => [String(p.userId), p]));
  for (const place of places) {
    const p = prefs.get(String(place.userId));
    if (p?.places !== false && place.dist <= (p?.radiusMeters ?? place.radiusMeters)) {
      add(place.userId, "Saved place · " + place.label);
    }
  }
  recipients.delete(actor);
  const alerts = [...recipients].filter(([id]) => !update || prefs.get(id)?.updates !== false)
    .map(([userId, reasons]) => ({
      userId, issueId: issue._id, category: issue.category,
      type: update ? "status_change" : "nearby_issue",
      title: update ? issue.title + " · " + STATUS_LABELS[issue.status]
        : "New " + CATEGORY_LABELS[issue.category].toLowerCase() + " reported nearby",
      locationLabel: issue.address || issue.title,
      source: [...reasons].join(" · "),
      createdAt: update ? new Date() : issue.createdAt,
    }));
  if (alerts.length) await Alert.insertMany(alerts);
}

const STATUS_NOTES: Record<Status, string> = {
  unconfirmed: "Awaiting resident verification",
  open: "Issue reopened for review",
  in_progress: "Assigned to a field team",
  repair_submitted: "Repair completed, awaiting resident confirmation",
  resolved: "Issue marked as resolved",
  disputed: "Resolution disputed, under review",
};

export async function changeStatus(ref: string, actorId: string, status: Status, note?: string, team?: string, imageUrl?: string) {
  validatePhoto(imageUrl);
  const issue = await findIssue(ref);
  if (issue.status === status && !note && !team && !imageUrl) {
    throw new ApiError(409, `Issue is already ${STATUS_LABELS[status].toLowerCase()}`);
  }
  const entry = {
    team: team ?? issue.team, imageUrl,
    title: STATUS_LABELS[status],
    description: note?.trim() || STATUS_NOTES[status],
    status,
    at: new Date(),
  };
  const updated = await Issue.findOneAndUpdate(
    { _id: issue._id, status: issue.status },
    {
      $set: { status, ...(team && { team }) },
      // An officer has looked at the case, so it no longer needs review.
      $unset: { reviewFlaggedAt: 1 },
      ...(status === "repair_submitted" && issue.status !== status && { $inc: { round: 1 } }),
      $push: { history: entry },
    },
    { new: true },
  ).lean<IssueLean>();
  if (!updated) throw new ApiError(409, "Issue was just updated. Reload and try again.");

  await notifyIssue(updated, actorId, true);
  return updated;
}

function isRepair(issue: IssueLean) {
  return ["repair_submitted", "unconfirmed", "disputed", "resolved"].includes(issue.status);
}

function observationKey(issue: IssueLean, userId: string) {
  return (isRepair(issue) ? "repair_" + (issue.round ?? 0) : "original") + "_" + userId;
}

export async function observe(ref: string, userId: string, answer: string, round: number) {
  const issue = await findIssue(ref);
  if (String(issue.reporterId) === userId) throw new ApiError(403, "Cannot verify your own report");
  if (issue.category === "notice" || ["resolved", "disputed"].includes(issue.status)
      || round !== (issue.round ?? 0)) throw new ApiError(409, "Verification unavailable. Refresh the issue.");
  const valid = isRepair(issue) ? ["fixed", "still_there"] : ["present", "absent"];
  if (answer !== "unsure" && !valid.includes(answer)) throw new ApiError(400, "Invalid answer for this phase");
  const dispute = answer === "still_there";
  const updated = await Issue.findOneAndUpdate(
    { _id: issue._id, status: issue.status, round: issue.round ?? { $exists: false } },
    {
      $set: { ["votes." + observationKey(issue, userId)]: answer, ...(dispute && { status: "disputed" }) },
      ...(dispute && { $push: { history: {
        title: "Disputed", description: "Resident says the issue remains. Review requested.",
        status: "disputed", at: new Date(),
      } } }),
    }, { new: true },
  ).lean<IssueLean>();
  if (!updated) throw new ApiError(409, "Refresh the issue before voting");
  if (dispute) await notifyIssue(updated, userId, true);
  if (answer === "absent") return (await flagForReview(updated, userId)) ?? updated;
  return updated;
}

/** Counts residents' answers on the original report (not on repairs). */
function countVotes(issue: IssueLean, answer: "present" | "absent"): number {
  return Object.entries(issue.votes ?? {}).filter(([key, value]) =>
    key.startsWith("original_") && value === answer).length;
}

/**
 * Flags a reported issue for officer review once enough residents say it is
 * not there. The status is left unchanged. Only the request that sets the flag
 * sends alerts, so officers are notified once per review.
 */
async function flagForReview(issue: IssueLean, actorId: string): Promise<IssueLean | null> {
  const absent = countVotes(issue, "absent");
  if (isRepair(issue) || issue.reviewFlaggedAt || absent < env.absentReviewThreshold) return null;
  const flagged = await Issue.findOneAndUpdate(
    { _id: issue._id, reviewFlaggedAt: { $exists: false } },
    {
      $set: { reviewFlaggedAt: new Date() },
      $push: { history: {
        title: "Flagged for review",
        description: `${absent} residents say this issue is not there. Officer review requested.`,
        status: issue.status,
        team: issue.team,
        at: new Date(),
      } },
    },
    { new: true },
  ).lean<IssueLean>();
  if (!flagged) return null;

  const staff = await User.find({
    role: { $in: ["officer", "moderator"] },
    status: "active",
    _id: { $ne: toObjectId(actorId) },
  }).select("_id").lean();
  if (staff.length) {
    await Alert.insertMany(staff.map(u => ({
      userId: u._id,
      issueId: flagged._id,
      type: "review_needed" as const,
      category: flagged.category,
      title: `Check ${flagged.code}: ${absent} residents say it is not there`,
      locationLabel: flagged.address || flagged.title,
      source: "Needs review",
    })));
  }
  return flagged;
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: number })?.code === 11000;
}

export async function setSupport(ref: string, userId: string, on: boolean): Promise<IssueLean> {
  const issue = await findIssue(ref);
  const link = { issueId: issue._id, userId: toObjectId(userId) };
  if (on) {
    try {
      const result = await IssueSupport.updateOne(link, { $setOnInsert: link }, { upsert: true });
      if (result.upsertedCount) await Issue.updateOne({ _id: issue._id }, { $inc: { supporterCount: 1 } });
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
    }
  } else {
    const result = await IssueSupport.deleteOne(link);
    if (result.deletedCount) {
      await Issue.updateOne({ _id: issue._id, supporterCount: { $gt: 0 } }, { $inc: { supporterCount: -1 } });
    }
  }
  return findIssue(String(issue._id));
}

export async function setFollow(ref: string, userId: string, on: boolean): Promise<IssueLean> {
  const issue = await findIssue(ref);
  const link = { issueId: issue._id, userId: toObjectId(userId) };
  if (on) {
    try {
      await IssueFollow.updateOne(link, { $setOnInsert: link }, { upsert: true });
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
    }
  } else {
    await IssueFollow.deleteOne(link);
  }
  return issue;
}
