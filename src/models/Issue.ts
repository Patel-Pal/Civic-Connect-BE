import mongoose, { Schema, type Types } from "mongoose";
import {
  CATEGORIES,
  SEVERITIES,
  STATUSES,
  type Category,
  type Severity,
  type Status,
} from "../utils/categories.js";

export interface IHistoryEntry {
  title: string;
  description: string;
  status: Status;
  team?: string;
  imageUrl?: string;
  at: Date;
}

export interface IIssue {
  code: string;
  title: string;
  description: string;
  category: Category;
  status: Status;
  address: string;
  location: { type: "Point"; coordinates: [number, number] };
  imageUrl?: string;
  reporterId: Types.ObjectId;
  team?: string;
  archives?: {actor:string; votes:Record<string,string>; hash?:string; round:number; result?:string; electorate?:string[]; voteEnd?:Date}[];
  votePercent?: number;
  electorate?: string[];
  voteEnd?: Date;
  result?: 'verified' | 'unconfirmed' | 'disputed' | 'manual_review' | 'resolution_review' | 'superseded';
  closedAt?: Date;
  reopens?: number;
  round?: number;
  votes?: Record<string, string>;
  /** Set for a split vote or a resolution review. Cleared by an officer update. */
  reviewFlaggedAt?: Date;
  severity: Severity;
  /** Who set the current severity. Officer-set severity counts as verified. */
  severitySource: "default" | "reporter" | "officer";
  dangerToLife: boolean;
  /** Last time an officer updated the case. */
  officerReviewedAt?: Date;
  supporterCount: number;
  history: IHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const historySchema = new Schema<IHistoryEntry>(
  {
    title: { type: String, required: true, maxlength: 120 },
    description: { type: String, default: "", maxlength: 500 },
    status: { type: String, enum: STATUSES, required: true },
    team: String,
    imageUrl: String,
    at: { type: Date, required: true, default: Date.now },
  },
  { _id: false },
);

const issueSchema = new Schema<IIssue>(
  {
    code: { type: String, required: true, unique: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: "", trim: true, maxlength: 2000 },
    category: { type: String, enum: CATEGORIES, required: true, index: true },
    status: { type: String, enum: STATUSES, default: "open", index: true },
    address: { type: String, default: "", trim: true, maxlength: 300 },
    location: {
      type: { type: String, enum: ["Point"], required: true, default: "Point" },
      coordinates: {
        type: [Number],
        required: true,
        validate: {
          validator: (v: number[]) =>
            v.length === 2 && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90,
          message: "Invalid coordinates",
        },
      },
    },
    imageUrl: { type: String, maxlength: 200 },
    reporterId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    team: String,
    archives: {type:[Schema.Types.Mixed],default:undefined},
    votePercent: Number,
    electorate: {type: [String], default: undefined},
    voteEnd: {type: Date, index: true},
    result: String, closedAt: Date,
    reopens: {type: Number, default: 0},
    round: { type: Number, default: 0 },
    votes: { type: Schema.Types.Mixed, default: {} },
    reviewFlaggedAt: Date,
    severity: { type: String, enum: SEVERITIES, default: "moderate", index: true },
    severitySource: { type: String, enum: ["default", "reporter", "officer"], default: "default" },
    dangerToLife: { type: Boolean, default: false },
    officerReviewedAt: Date,
    supporterCount: { type: Number, default: 0, min: 0 },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);
issueSchema.index({ location: "2dsphere" });
issueSchema.index({ createdAt: -1 });

export const Issue = mongoose.model<IIssue>("Issue", issueSchema);

const counterSchema = new Schema<{ _id: string; seq: number }>({
  _id: String,
  seq: { type: Number, default: 0 },
});
const Counter = mongoose.model("Counter", counterSchema);

/** Returns the next public tracking code, starting at CC-1001. */
export async function nextIssueCode(): Promise<string> {
  const counter = await Counter.findOneAndUpdate(
    { _id: "issue" },
    { $inc: { seq: 1 } },
    { upsert: true, new: true },
  );
  return `CC-${1000 + counter.seq}`;
}
