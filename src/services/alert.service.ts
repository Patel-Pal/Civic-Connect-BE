import { Types } from "mongoose";
import { Alert } from "../models/Alert.js";
import { AlertPlace, MAX_PLACES_PER_USER, type IAlertPlace } from "../models/AlertPlace.js";
import { ApiError } from "../utils/apiError.js";

type Lean<T> = T & { _id: Types.ObjectId };

const oid = (id: string) => new Types.ObjectId(id);

export function toPlaceJson(p: Lean<IAlertPlace>) {
  return {
    id: String(p._id),
    label: p.label,
    areaSubtitle: p.areaSubtitle,
    latitude: p.location.coordinates[1],
    longitude: p.location.coordinates[0],
    radiusMeters: p.radiusMeters,
  };
}

export async function listPlaces(userId: string) {
  const places = await AlertPlace.find({ userId: oid(userId) })
    .sort({ createdAt: 1, _id: 1 })
    .lean<Lean<IAlertPlace>[]>();
  return { places: places.map(toPlaceJson) };
}

export interface PlaceInput {
  label: string;
  areaSubtitle?: string;
  latitude: number;
  longitude: number;
  radiusMeters?: number;
}

export async function createPlace(userId: string, input: PlaceInput) {
  const owned = await AlertPlace.countDocuments({ userId: oid(userId) });
  if (owned >= MAX_PLACES_PER_USER) {
    throw new ApiError(400, `You can save up to ${MAX_PLACES_PER_USER} alert places`);
  }
  const place = await AlertPlace.create({
    userId: oid(userId),
    label: input.label,
    areaSubtitle: input.areaSubtitle ?? "",
    location: { type: "Point", coordinates: [input.longitude, input.latitude] },
    ...(input.radiusMeters && { radiusMeters: input.radiusMeters }),
  });
  return toPlaceJson(place.toObject() as Lean<IAlertPlace>);
}

export async function updatePlace(userId: string, id: string, input: Partial<PlaceInput>) {
  const set: Record<string, unknown> = {};
  if (input.label !== undefined) set.label = input.label;
  if (input.areaSubtitle !== undefined) set.areaSubtitle = input.areaSubtitle;
  if (input.radiusMeters !== undefined) set.radiusMeters = input.radiusMeters;
  if (input.latitude !== undefined && input.longitude !== undefined) {
    set.location = { type: "Point", coordinates: [input.longitude, input.latitude] };
  }
  const place = await AlertPlace.findOneAndUpdate(
    { _id: id, userId: oid(userId) },
    { $set: set },
    { new: true, runValidators: true },
  ).lean<Lean<IAlertPlace>>();
  if (!place) throw new ApiError(404, "Alert place not found");
  return toPlaceJson(place);
}

export async function deletePlace(userId: string, id: string) {
  const result = await AlertPlace.deleteOne({ _id: id, userId: oid(userId) });
  if (!result.deletedCount) throw new ApiError(404, "Alert place not found");
}

export async function listAlerts(userId: string, unreadOnly: boolean, page: number, limit: number) {
  const filter = { userId: oid(userId), ...(unreadOnly && { isRead: false }) };
  const [items, total, unreadCount] = await Promise.all([
    Alert.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Alert.countDocuments(filter),
    Alert.countDocuments({ userId: oid(userId), isRead: false }),
  ]);
  return {
    alerts: items.map(a => ({
      id: String(a._id),
      issueId: String(a.issueId),
      type: a.type,
      title: a.title,
      locationLabel: a.locationLabel,
      category: a.category,
      source: a.source,
      isRead: a.isRead,
      createdAt: a.createdAt,
    })),
    page,
    limit,
    total,
    unreadCount,
    hasMore: page * limit < total,
  };
}

export async function unreadCount(userId: string) {
  return { unreadCount: await Alert.countDocuments({ userId: oid(userId), isRead: false }) };
}

export async function markRead(userId: string, id: string) {
  const result = await Alert.updateOne({ _id: id, userId: oid(userId) }, { isRead: true });
  if (!result.matchedCount) throw new ApiError(404, "Alert not found");
}

export async function markAllRead(userId: string) {
  const result = await Alert.updateMany({ userId: oid(userId), isRead: false }, { isRead: true });
  return { updated: result.modifiedCount };
}
