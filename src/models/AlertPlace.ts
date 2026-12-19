import mongoose, { Schema, type Types } from "mongoose";

export const MIN_RADIUS_METERS = 100;
export const MAX_RADIUS_METERS = 5000;
export const MAX_PLACES_PER_USER = 10;

export interface IAlertPlace {
  userId: Types.ObjectId;
  label: string;
  areaSubtitle: string;
  location: { type: "Point"; coordinates: [number, number] };
  radiusMeters: number;
  createdAt: Date;
}

const alertPlaceSchema = new Schema<IAlertPlace>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    label: { type: String, required: true, trim: true, maxlength: 40 },
    areaSubtitle: { type: String, default: "", trim: true, maxlength: 200 },
    location: {
      type: { type: String, enum: ["Point"], required: true, default: "Point" },
      coordinates: { type: [Number], required: true },
    },
    radiusMeters: {
      type: Number,
      default: 500,
      min: MIN_RADIUS_METERS,
      max: MAX_RADIUS_METERS,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
alertPlaceSchema.index({ location: "2dsphere" });

export const AlertPlace = mongoose.model<IAlertPlace>("AlertPlace", alertPlaceSchema);
