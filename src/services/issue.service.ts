import fs from "node:fs";
import path from "node:path";
import { type PipelineStage, Types } from "mongoose";
import { env } from "../config/env.js";
import { Alert } from "../models/Alert.js";
import { AlertPlace, MAX_RADIUS_METERS } from "../models/AlertPlace.js";
import { Issue, nextIssueCode, type IIssue } from "../models/Issue.js";
import { IssueFollow, IssueSupport } from "../models/IssueLinks.js";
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
  sort: "nearest" | "newest" | "relevant";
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
    match.$or = [{ title: rx }, { address: rx }, { code: rx }];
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

export async function createIssue(input: NewIssue): Promise<IssueLean> {
  if (input.imageUrl) {
    if (!UPLOAD_PATH.test(input.imageUrl) || !fs.existsSync(path.join(env.uploadDir, path.basename(input.imageUrl)))) {
      throw new ApiError(400, "Photo not found. Upload it again.");
    }
  }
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
  await notifyNearby(issue);
  return issue;
}

/** Alerts every user with a saved place whose radius covers the new issue. */
async function notifyNearby(issue: IssueLean): Promise<void> {
  const places = await AlertPlace.aggregate<{ userId: Types.ObjectId; label: string }>([
    {
      $geoNear: {
        near: { type: "Point", coordinates: [...issue.location.coordinates] },
        distanceField: "dist",
        spherical: true,
        maxDistance: MAX_RADIUS_METERS,
        query: { userId: { $ne: issue.reporterId } },
      },
    },
    { $match: { $expr: { $lte: ["$dist", "$radiusMeters"] } } },
  ]);
  const seen = new Set<string>();
  const alerts = [];
  for (const place of places) {
    const key = String(place.userId);
    if (seen.has(key)) continue;
    seen.add(key);
    alerts.push({
      userId: place.userId,
      issueId: issue._id,
      type: "nearby_issue" as const,
      title: `New ${CATEGORY_LABELS[issue.category].toLowerCase()} reported nearby`,
      locationLabel: issue.address || issue.title,
      category: issue.category,
      source: `Saved place \u00B7 ${place.label}`,
      createdAt: issue.createdAt,
    });
  }
  if (alerts.length) await Alert.insertMany(alerts);
}

const STATUS_NOTES: Record<Status, string> = {
  open: "Issue reopened for review",
  in_progress: "Assigned to a field team",
  repair_submitted: "Repair completed, awaiting resident confirmation",
  resolved: "Issue marked as resolved",
  disputed: "Resolution disputed, under review",
};

export async function changeStatus(ref: string, actorId: string, status: Status, note?: string) {
  const issue = await findIssue(ref);
  if (issue.status === status) {
    throw new ApiError(409, `Issue is already ${STATUS_LABELS[status].toLowerCase()}`);
  }
  const entry = {
    title: STATUS_LABELS[status],
    description: note?.trim() || STATUS_NOTES[status],
    status,
    at: new Date(),
  };
  const updated = await Issue.findOneAndUpdate(
    { _id: issue._id, status: issue.status },
    { $set: { status }, $push: { history: entry } },
    { new: true },
  ).lean<IssueLean>();
  if (!updated) throw new ApiError(409, "Issue was just updated. Reload and try again.");

  const followers = await IssueFollow.find({ issueId: issue._id }).select("userId").lean();
  const recipients = new Map<string, string>();
  followers.forEach(f => recipients.set(String(f.userId), "Following"));
  recipients.set(String(issue.reporterId), "Your report");
  recipients.delete(actorId);
  if (recipients.size) {
    await Alert.insertMany(
      [...recipients].map(([userId, source]) => ({
        userId: toObjectId(userId),
        issueId: issue._id,
        type: "status_change" as const,
        title: `${issue.title} is now ${STATUS_LABELS[status].toLowerCase()}`,
        locationLabel: issue.address || issue.title,
        category: issue.category,
        source,
      })),
    );
  }
  return updated;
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
