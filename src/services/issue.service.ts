import { AlertSettings } from "../models/AlertSettings.js";
import {createHash} from "node:crypto";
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
  SEVERITY_LABELS,
  SEVERITY_RANK,
  STATUS_LABELS,
  initialSeverity,
  type Category,
  type Severity,
  type Status,
} from "../utils/categories.js";
import { escapeRegex } from "../utils/http.js";

export type IssueLean = IIssue & { __v?:number; _id: Types.ObjectId; distanceMeters?: number };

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

export function threshold(n: number, percent = env.votePercent) {
  return { percent, required: Math.max(1, Math.ceil(n * percent / 100)) };
}

const options = ['present', 'absent', 'resolved', 'unsure'] as const;
type Answer = typeof options[number];

function tally(i: IssueLean) {
  const counts = { present: 0, absent: 0, resolved: 0, unsure: 0 };
  for (const user of i.electorate ?? []) {
    const answer = i.votes?.['original_' + user] as Answer;
    if (options.includes(answer)) counts[answer]++;
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return { counts, total, notVoted: (i.electorate?.length ?? 0) - total };
}

export function decision(counts: Record<Answer,number>, required: number) {
  const winners = (['present','absent','resolved'] as const).filter(k => counts[k] >= required);
  if (winners.length > 1) return 'manual_review';
  if (winners[0] === 'present') return 'verified';
  if (winners[0] === 'absent') return 'disputed';
  if (winners[0] === 'resolved') return 'resolution_review';
  return 'unconfirmed';
}

const day = 86400000;
async function startVote(coordinates: number[], reporter: string, at: Date) {
  const ids = await AlertSettings.distinct('userId', {
    location: { $geoWithin: { $centerSphere: [coordinates, 500 / 6378100] } },
  });
  const eligible = await User.find({ _id: { $in: ids, $ne: reporter }, status: 'active', role: 'citizen' }).select('_id').lean();
  return { votePercent: env.votePercent, electorate: eligible.map(u => String(u._id)), voteEnd: new Date(+at + 2 * day) };
}

function reopenAt(i: IssueLean) {
  return new Date(+(i.closedAt ?? i.history.at(-1)?.at ?? i.updatedAt) + env.cooldownDays * day);
}

function voting(i: IssueLean, viewer: Viewer) {
  if (i.category === 'notice') return null;
  const n = i.electorate?.length ?? 0;
  const closed = ['resolved','unconfirmed'].includes(i.status);
  return { ...threshold(n,i.votePercent), ...tally(i), activeUsers: n, radiusMeters: 500, endsAt: i.voteEnd ?? null,
    result: i.result ?? null, eligible: !!viewer.userId && !!i.electorate?.includes(viewer.userId),
    reopens: i.reopens ?? 0, reopenLimit: 3, reopenAt: closed ? reopenAt(i) : null };
}

async function settle(i: IssueLean): Promise<IssueLean> {
  if (i.category === 'notice' || !['open','in_progress'].includes(i.status) || i.result) return i;
  if (!i.voteEnd) {
    const snapshot = await startVote(i.location.coordinates,String(i.reporterId),i.createdAt);
    const fresh = await Issue.findOneAndUpdate({_id:i._id,status:i.status,voteEnd:{$exists:false}},
      {$set:snapshot},{new:true}).lean<IssueLean>();
    return fresh ? settle(fresh) : findIssue(String(i._id));
  }
  if (+i.voteEnd > Date.now()) return i;
  const {counts} = tally(i);
  const {required} = threshold(i.electorate?.length ?? 0,i.votePercent);
  const result = decision(counts, required);
  const review = result === 'manual_review' || result === 'resolution_review';
  // An officer already working on the case keeps it open when residents do
  // not confirm it in time, so the work can still be resolved with proof.
  const keepWorking = result === 'unconfirmed' && i.status === 'in_progress';
  const status = keepWorking ? i.status : result === 'disputed' || result === 'unconfirmed' ? result : i.status;
  const title = {
    verified:'Community verified', disputed:'Disputed', unconfirmed:'Unconfirmed',
    manual_review:'Manual review', resolution_review:'Resolution review required',
  }[result];
  const description = [
    counts.present+' confirmed', counts.absent+' incorrect', counts.resolved+' already resolved',
    counts.unsure+' unable to verify', required+' required',
    ...(keepWorking ? ['Work continues because an officer accepted the case'] : []),
  ].join(' · ');
  const updated = await Issue.findOneAndUpdate({_id:i._id,status:i.status,voteEnd:i.voteEnd,result:{$exists:false},__v:i.__v ?? {$exists:false}},
    {$unset: review ? {} : {reviewFlaggedAt:1},$set:{status,result,...(review && {reviewFlaggedAt:i.voteEnd}),...(status==='unconfirmed' && {closedAt:i.voteEnd})},$inc:{__v:1},
      $push:{history:{title,status,at:i.voteEnd,description}}},
    {new:true}).lean<IssueLean>();
  if (!updated) return findIssue(String(i._id));
  if (review) await alertReviewers(updated,title);
  await notifyIssue(updated,'',true,title);
  return updated;
}

export async function closeExpiredVotes(){
  const pending = Issue.find({category:{$ne:'notice'},status:{$in:['open','in_progress']},result:{$exists:false},
    $or:[{voteEnd:{$lte:new Date()}},{voteEnd:{$exists:false}}]}).lean<IssueLean[]>().cursor();
  for await (const issue of pending) await settle(issue);
}

export async function serializeIssues(issues: IssueLean[], viewer: Viewer) {
  issues = await Promise.all(issues.map(settle));
  const { supported, followed } = await viewerFlags(viewer, issues);
  return issues.map(i => {
    const id = String(i._id);
    return {
      id,
      code: i.code, voting: voting(i,viewer),
      team: i.team ?? null,
      round: i.round ?? 0,
      myObservation: viewer.userId ? i.votes?.["original_"+viewer.userId] ?? null : null,
      confirmedCount: countVotes(i, "present"),
      absentCount: countVotes(i, "absent"),
      needsReview: !!i.reviewFlaggedAt,
      severity: i.severity ?? "moderate",
      severityVerified: isSeverityVerified(i),
      dangerToLife: i.dangerToLife ?? false,
      credibility: credibilityOf(i),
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
      reopens: i.reopens ?? 0,
      lastReopen: lastReopenOf(i, viewer),
      resolutions: resolutionsOf(i, viewer),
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

/** Absolute link for a stored upload path, or null. */
function mediaUrl(viewer: Viewer, value?: string): string | null {
  return value ? viewer.base + value : null;
}

/**
 * Every resolution an officer recorded, newest first. The first one is the
 * current "after" photo when the issue is resolved; the rest are earlier
 * resolutions from before the case was reopened.
 */
function resolutionsOf(i: IssueLean, viewer: Viewer) {
  return i.history
    .filter(h => h.status === "resolved" && h.title === STATUS_LABELS.resolved)
    .reverse()
    .map(h => ({ imageUrl: mediaUrl(viewer, h.imageUrl), note: h.description, team: h.team ?? null, at: h.at }));
}

/** The newest reopen request with the citizen's evidence, if the issue was ever reopened. */
function lastReopenOf(i: IssueLean, viewer: Viewer) {
  if (!i.reopens) return null;
  const entry = [...i.history].reverse().find(h => h.title === "Reopened");
  if (!entry) return null;
  return {
    at: entry.at,
    note: entry.description,
    imageUrl: mediaUrl(viewer, entry.imageUrl),
    isVideo: !!entry.imageUrl?.endsWith(".mp4"),
  };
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
  return settle(issue);
}

export interface ListQuery {
  duplicateCheck?: boolean;
  lat?: number;
  lng?: number;
  radius: number;
  category?: Category;
  status?: Status;
  since?: Date;
  q?: string;
  sort: "nearest" | "newest" | "support" | "relevant";
  /** Only issues with one of these severities. */
  severities?: Severity[];
  /** Only issues that citizens reopened and that are not closed again. */
  reopened?: boolean;
  page: number;
  limit: number;
}

/**
 * Severity rank (0 to 3) computed inside MongoDB for sorting. Mirrors
 * isSeverityVerified: an unverified critical ranks the same as high, so a
 * single report cannot jump to the top of the list.
 */
const PRESENT_VOTES = {
  $size: {
    $filter: {
      input: { $objectToArray: { $ifNull: ["$votes", {}] } },
      cond: {
        $and: [
          { $eq: [{ $substrCP: ["$$this.k", 0, 9] }, "original_"] },
          { $eq: ["$$this.v", "present"] },
        ],
      },
    },
  },
};
const SEVERITY_VERIFIED = {
  $and: [
    { $eq: [{ $ifNull: ["$reviewFlaggedAt", null] }, null] },
    { $ne: ["$status", "disputed"] },
    { $or: [{ $eq: ["$severitySource", "officer"] }, { $gte: [PRESENT_VOTES, env.criticalConfirmations] }] },
  ],
};
const SEVERITY_SCORE_RANK = {
  $switch: {
    branches: [
      { case: { $eq: ["$severity", "low"] }, then: SEVERITY_RANK.low },
      { case: { $eq: ["$severity", "high"] }, then: SEVERITY_RANK.high },
      {
        case: { $eq: ["$severity", "critical"] },
        then: { $cond: [SEVERITY_VERIFIED, SEVERITY_RANK.critical, SEVERITY_RANK.high] },
      },
    ],
    default: SEVERITY_RANK.moderate,
  },
};

export async function listIssues(query: ListQuery, viewer: Viewer) {
  const hasGeo = query.lat !== undefined && query.lng !== undefined;
  const match: Record<string, unknown> = {};
  if (query.category) match.category = query.category;
  if (query.status) match.status = query.status;
  if (query.reopened) {
    match.reopens = { $gt: 0 };
    if (!query.status) match.status = { $nin: ["resolved", "unconfirmed"] };
  }
  if (query.duplicateCheck) {
    match.status = { $in: ["open", "in_progress", "repair_submitted"] };
    match.category = { $ne: "notice" };
  }
  if (query.since) match.createdAt = { $gte: query.since };
  if (query.severities?.length) {
    // Issues saved before severity existed count as moderate.
    match.severity = query.severities.includes("moderate")
      ? { $in: [...query.severities, null] }
      : { $in: query.severities };
  }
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
        $add: [
          // Severity outweighs popularity: one level is worth 30 supporters.
          { $multiply: [SEVERITY_SCORE_RANK, 3000] },
          { $multiply: ["$supporterCount", 100] },
          { $multiply: [-1, { $divide: [{ $ifNull: ["$distanceMeters", 0] }, 50] }] },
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
  /** Reporter's choice. Defaults by category when omitted. */
  severity?: Severity;
  /** "Is anyone in danger right now?" Raises severity to at least high. */
  dangerToLife?: boolean;
}

export function validatePhoto(imageUrl?: string) {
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
    ...(input.category !== 'notice' && await startVote([input.longitude,input.latitude],input.reporterId,at)),
    code: await nextIssueCode(),
    title: input.title,
    description: input.description ?? "",
    category: input.category,
    address: input.address ?? "",
    location: { type: "Point", coordinates: [input.longitude, input.latitude] },
    imageUrl: input.imageUrl,
    reporterId: toObjectId(input.reporterId),
    severity: initialSeverity(input.category, input.severity, input.dangerToLife),
    severitySource: input.severity || input.dangerToLife ? "reporter" : "default",
    dangerToLife: input.dangerToLife ?? false,
    history: [
      { title: "Reported", description: "Resident submitted a report", status: "open", at },
    ],
    createdAt: at,
  });
  const issue = doc.toObject() as IssueLean;
  await notifyIssue(issue, String(issue.reporterId), false);
  if (issue.severity === "critical") await alertStaffAboutCritical(issue);
  return issue;
}

/** Severity label used in alert titles, for example "High severity pothole". */
function severityPrefix(issue: IssueLean): string {
  if (issue.severity === "critical") {
    return isSeverityVerified(issue) ? "Critical " : "Possible critical ";
  }
  return issue.severity === "high" ? "High severity " : "";
}

/** Officers and moderators hear about every critical report so they can check it quickly. */
async function alertStaffAboutCritical(issue: IssueLean): Promise<void> {
  const staff = await User.find({
    role: { $in: ["officer", "moderator"] },
    status: "active",
    _id: { $ne: issue.reporterId },
  }).select("_id").lean();
  if (!staff.length) return;
  const verified = isSeverityVerified(issue);
  await Alert.insertMany(staff.map(u => ({
    userId: u._id,
    issueId: issue._id,
    type: "critical_issue" as const,
    category: issue.category,
    title: `Critical report ${issue.code}: ${issue.title}${verified ? "" : " (unverified)"}`,
    locationLabel: issue.address || issue.title,
    source: issue.dangerToLife ? "Danger to life" : "Critical severity",
  })));
}

async function notifyIssue(issue: IssueLean, actor: string, update: boolean, event?: string) {
  // Low-severity reports only appear on the map. Updates still reach followers.
  if (!update && issue.severity === "low") return;
  // High and critical reports reach residents twice as far away.
  const reach = !update && SEVERITY_RANK[issue.severity ?? "moderate"] >= SEVERITY_RANK.high ? 2 : 1;
  await AlertSettings.init();
  const near: IIssue["location"] = { type: "Point", coordinates: [...issue.location.coordinates] };
  const geo = { $geoNear: { near, distanceField: "dist", spherical: true, maxDistance: MAX_RADIUS_METERS * reach } };
  const [places, nearby, followers] = await Promise.all([
    AlertPlace.aggregate([geo]),
    AlertSettings.aggregate([geo, { $set: { radiusMeters: { $ifNull: ["$radiusMeters", 500] } } }, { $match: { near: true, $expr: { $lte: ["$dist", { $multiply: ["$radiusMeters", reach] }] } } }]),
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
    if (p?.places !== false && place.dist <= (p?.radiusMeters ?? place.radiusMeters) * reach) {
      add(place.userId, "Saved place · " + place.label);
    }
  }
  recipients.delete(actor);
  const alerts = [...recipients].filter(([id]) => !update || prefs.get(id)?.updates !== false)
    .map(([userId, reasons]) => ({
      userId, issueId: issue._id, category: issue.category,
      type: update ? "status_change" : "nearby_issue",
      title: update ? issue.title + " · " + (event ?? STATUS_LABELS[issue.status])
        : "New " + (severityPrefix(issue) + CATEGORY_LABELS[issue.category]).toLowerCase() + " reported nearby",
      locationLabel: issue.address || issue.title,
      source: [...reasons].join(" · "),
      createdAt: update ? new Date() : issue.createdAt,
    }));
  if (alerts.length) await Alert.insertMany(alerts);
}

const STATUS_NOTES: Record<Status, string> = {
  unconfirmed: "Verification closed without sufficient confirmation",
  open: "Issue reopened for review",
  in_progress: "Assigned to a field team",
  repair_submitted: "Repair completed, awaiting resident confirmation",
  resolved: "Issue marked as resolved",
  disputed: "Resolution disputed, under review",
};

export async function changeStatus(
  ref: string,
  actorId: string,
  status: Status,
  note?: string,
  team?: string,
  imageUrl?: string,
  severity?: Severity,
  /** Officer requests through the API must prove a resolution with a photo and a note. */
  requireProof = false,
) {
  validatePhoto(imageUrl);
  const issue = await findIssue(ref);
  if (['resolved','unconfirmed'].includes(issue.status) && status !== issue.status)
    throw new ApiError(409,'Reopen this incident with new evidence first.');
  const resolving = status === 'resolved' && issue.status !== status;
  if (resolving && !imageUrl && !note?.trim())
    throw new ApiError(400,'Attach a repair photo or provide a resolution note.');
  if (resolving && requireProof && issue.category !== 'notice') {
    if (!imageUrl) throw new ApiError(400,'Attach a photo taken after the repair.');
    if (!note?.trim()) throw new ApiError(400,'Add a resolution note describing the repair.');
  }
  if (resolving && imageUrl && (issue.imageUrl === imageUrl || issue.history.some(h => h.imageUrl === imageUrl)))
    throw new ApiError(400,'Upload a new photo of the completed repair.');
  const severityChanged = !!severity &&
    (severity !== issue.severity || issue.severitySource !== "officer");
  if (issue.status === status && !note && !team && !imageUrl && !severityChanged) {
    throw new ApiError(409, `Issue is already ${STATUS_LABELS[status].toLowerCase()}`);
  }
  const severityNote = severityChanged ? `Severity set to ${SEVERITY_LABELS[severity!]}` : "";
  const entry = {
    team: team ?? issue.team, imageUrl,
    title: issue.status === status && severityChanged && !note ? "Severity updated" : STATUS_LABELS[status],
    description: note?.trim() || severityNote || STATUS_NOTES[status],
    status,
    at: new Date(),
  };
  const updated = await Issue.findOneAndUpdate(
    { _id: issue._id, status: issue.status, round: issue.round ?? {$exists:false},result:issue.result ?? {$exists:false} },
    {
      $set: {
        status,
        ...(['resolved','unconfirmed'].includes(status) && status !== issue.status && {closedAt:entry.at}),
        ...(!['open','in_progress'].includes(status) && !issue.result && {result:'superseded'}),
        ...(issue.reviewFlaggedAt && {result:'superseded'}),
        officerReviewedAt: new Date(),
        ...(team && { team }),
        ...(severityChanged && { severity, severitySource: "officer" }),
      },
      // An officer has looked at the case, so it no longer needs review.
      $unset: { reviewFlaggedAt: 1 },
      ...(status === "repair_submitted" && issue.status !== status && { $inc: { round: 1 } }),
      $push: { history: entry },
    },
    { new: true },
  ).lean<IssueLean>();
  if (!updated) throw new ApiError(409, "Issue was just updated. Reload and try again.");

  const acceptedReopen = !!issue.reopens && status === 'in_progress' && issue.status !== status;
  const event = resolving && imageUrl ? 'Resolved with photo proof'
    : acceptedReopen ? 'Reopened case accepted, work restarted' : undefined;
  await notifyIssue(updated, actorId, true, event);
  return updated;
}

export async function reopen(ref:string,userId:string,round:number,note:string,media?:string){
  const i = await findIssue(ref);
  const now = new Date();
  if(i.category==='notice' || !['resolved','unconfirmed'].includes(i.status) || (i.round??0)!==round)
    throw new ApiError(409,'Only a closed incident can be reopened. Refresh the report.');
  if((i.reopens??0)>=3) throw new ApiError(409,'Reopening limit reached.');
  if(reopenAt(i)>now) throw new ApiError(409,'The cooling period is still active.');
  let hash:string|undefined;
  if(media){
    if(!/^\/uploads\/[a-zA-Z0-9-]+\.(jpg|webp|png|mp4)$/.test(media))
      throw new ApiError(400,'Upload evidence first.');
    const file=path.join(env.uploadDir,path.basename(media));
    const stat=await fs.promises.stat(file).catch(()=>null);
    if(!stat || stat.mtimeMs < +(i.closedAt ?? i.history.at(-1)?.at ?? i.updatedAt)
      || i.imageUrl===media || i.history.some(h=>h.imageUrl===media))
      throw new ApiError(400,'Attach a new photo or video.');
    const digest=async (name:string)=> createHash('sha256').update(await fs.promises.readFile(name)).digest('hex');
    hash=await digest(file);
    if(i.archives?.some(a=>a.hash===hash))throw new ApiError(400,'Evidence already used.');
    for(const url of [i.imageUrl,...i.history.map(h=>h.imageUrl)]){
      if(url && hash===await digest(path.join(env.uploadDir,path.basename(url))).catch(()=>null))
        throw new ApiError(400,'Evidence already used.');
    }
  }else if(userId===String(i.reporterId) || i.archives?.some(a=>a.actor===userId) || note.length<10){
    throw new ApiError(400,'Supply fresh evidence or an independent report of at least 10 characters.');
  }
  const snapshot=await startVote(i.location.coordinates,String(i.reporterId),now);
  const next=await Issue.findOneAndUpdate({_id:i._id,status:i.status,round:i.round??{$exists:false},
    reopens:i.reopens??{$exists:false}},
    {$set:{...snapshot,status:'open',votes:{}},$inc:{round:1,reopens:1,__v:1},
     $unset:{closedAt:1,result:1,reviewFlaggedAt:1,officerReviewedAt:1},
     $push:{archives:{actor:userId,round,votes:i.votes??{},result:i.result,hash,electorate:i.electorate,voteEnd:i.voteEnd},
       history:{title:'Reopened',status:'open',at:now,imageUrl:media,
         description:note||'New evidence submitted. Voting restarted.'}}},
    {new:true}).lean<IssueLean>();
  if(!next)throw new ApiError(409,'Incident changed. Refresh before reopening.');
  await notifyIssue(next,userId,true,'Reopened');
  return next;
}

export async function observe(ref: string, userId: string, answer: string, round: number) {
  const issue = await findIssue(ref);
  if (String(issue.reporterId) === userId) throw new ApiError(403, "Cannot verify your own report");
  if (issue.category === "notice" || ["resolved", "disputed","unconfirmed"].includes(issue.status)
      || round !== (issue.round ?? 0)) throw new ApiError(409, "Verification unavailable. Refresh the issue.");
  if (issue.result || !issue.voteEnd || +issue.voteEnd <= Date.now())
    throw new ApiError(409,'Voting has closed.');
  if (!issue.electorate?.includes(userId))
    throw new ApiError(403,'Only nearby residents in this round can vote.');
  if (!options.includes(answer as Answer)) throw new ApiError(400,'Invalid vote');
  const updated = await Issue.findOneAndUpdate(
    { _id: issue._id, status: issue.status, round: issue.round ?? { $exists: false },
      voteEnd:{$gt:new Date()},result:{$exists:false} },
    { $inc:{__v:1}, $set:{['votes.original_'+userId]:answer} }, {new:true},
  ).lean<IssueLean>();
  if (!updated) throw new ApiError(409, 'Refresh the issue before voting');
  return updated;
}

/** Counts residents' answers on the original report (not on repairs). */
function countVotes(issue: IssueLean, answer: "present" | "absent"): number {
  return Object.entries(issue.votes ?? {}).filter(([key, value]) =>
    key.startsWith("original_") && (!issue.electorate || issue.electorate.includes(key.slice(9))) && value === answer).length;
}

/**
 * A severity is verified when an officer set it, or when enough residents
 * confirmed the issue is there. A report flagged for review is never verified.
 */
export function isSeverityVerified(issue: IssueLean): boolean {
  if (issue.reviewFlaggedAt || issue.status === "disputed") return false;
  return issue.severitySource === "officer" ||
    countVotes(issue, "present") >= env.criticalConfirmations;
}

export type Credibility =
  | "disputed" | "needs_review" | "authority_verified" | "community_verified" | "unverified";

/** How far the report can be trusted, worked out from votes and officer actions. */
export function credibilityOf(issue: IssueLean): Credibility {
  if (issue.status === "disputed") return "disputed";
  if (issue.result === 'verified' && !issue.officerReviewedAt) return 'community_verified';
  if (issue.reviewFlaggedAt) return "needs_review";
  if (issue.officerReviewedAt || issue.severitySource === "officer") return "authority_verified";

  return "unverified";
}

async function alertReviewers(issue: IssueLean, title: string) {
  const staff = await User.find({role:{$in:['officer','moderator']},status:'active'}).select('_id').lean();
  if (staff.length) await Alert.insertMany(staff.map(u => ({
    userId:u._id, issueId:issue._id, type:'review_needed' as const, category:issue.category,
    title:issue.code+' · '+title, locationLabel:issue.address || issue.title, source:'Community vote',
  })));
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
