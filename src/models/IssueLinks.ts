import mongoose, { Schema, type Types } from "mongoose";

interface ILink {
  issueId: Types.ObjectId;
  userId: Types.ObjectId;
  createdAt: Date;
}

function linkModel(name: string) {
  const schema = new Schema<ILink>(
    {
      issueId: { type: Schema.Types.ObjectId, ref: "Issue", required: true },
      userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  );
  schema.index({ issueId: 1, userId: 1 }, { unique: true });
  return mongoose.model<ILink>(name, schema);
}

/** A citizen confirming that an issue exists. One per user and issue. */
export const IssueSupport = linkModel("IssueSupport");

/** A citizen following an issue for status updates. One per user and issue. */
export const IssueFollow = linkModel("IssueFollow");
