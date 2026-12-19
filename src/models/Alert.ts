import mongoose, { Schema, type Types } from "mongoose";
import { CATEGORIES, type Category } from "../utils/categories.js";

export interface IAlert {
  userId: Types.ObjectId;
  issueId: Types.ObjectId;
  type: "nearby_issue" | "status_change" | "review_needed" | "critical_issue";
  title: string;
  locationLabel: string;
  category: Category;
  source: string;
  isRead: boolean;
  createdAt: Date;
}

const alertSchema = new Schema<IAlert>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    issueId: { type: Schema.Types.ObjectId, ref: "Issue", required: true },
    type: { type: String, enum: ["nearby_issue", "status_change", "review_needed", "critical_issue"], required: true },
    title: { type: String, required: true, maxlength: 200 },
    locationLabel: { type: String, default: "", maxlength: 300 },
    category: { type: String, enum: CATEGORIES, required: true },
    source: { type: String, default: "", maxlength: 1500 },
    isRead: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
alertSchema.index({ userId: 1, createdAt: -1 });
alertSchema.index({ userId: 1, isRead: 1 });

export const Alert = mongoose.model<IAlert>("Alert", alertSchema);
