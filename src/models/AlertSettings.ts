import mongoose, { Schema } from "mongoose";

const schema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true, unique: true },
  near: { type: Boolean, default: true },
  places: { type: Boolean, default: true },
  updates: { type: Boolean, default: true },
  digest: { type: Boolean, default: false },
  radiusMeters: Number,
  location: {
    type: { type: String, enum: ["Point"] },
    coordinates: { type: [Number], default: undefined },
  },
});
schema.index({ location: "2dsphere" });
export const AlertSettings = mongoose.model("AlertSettings", schema);
