import bcrypt from "bcryptjs";
import mongoose, { type HydratedDocument, Schema } from "mongoose";

export type UserRole = "citizen" | "officer" | "moderator";

export interface IUser {
  name: string;
  email: string;
  phone?: string;
  sessions: string[];
  passwordHash: string;
  role: UserRole;
  assuranceTier: "demo" | "basic" | "verified";
  status: "active" | "suspended";
  createdAt: Date;
  updatedAt: Date;
}

export type UserDocument = HydratedDocument<IUser>;

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    phone: { type: String, trim: true, maxlength: 20 },
    sessions: { type: [String], default: [] },
    passwordHash: { type: String, required: true, select: false },
    role: {
      type: String,
      enum: ["citizen", "officer", "moderator"],
      default: "citizen",
    },
    assuranceTier: {
      type: String,
      enum: ["demo", "basic", "verified"],
      default: "demo",
    },
    status: {
      type: String,
      enum: ["active", "suspended"],
      default: "active",
    },
  },
  { timestamps: true },
);

userSchema.statics.hashPassword = async function (plain: string): Promise<string> {
  return bcrypt.hash(plain, 12);
};

export interface UserModel extends mongoose.Model<IUser> {
  hashPassword(plain: string): Promise<string>;
}

export const User = mongoose.model<IUser, UserModel>("User", userSchema);

export function toPublicUser(user: UserDocument) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    assuranceTier: user.assuranceTier,
    status: user.status,
    createdAt: user.createdAt,
  };
}