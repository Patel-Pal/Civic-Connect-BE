import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { User, toPublicUser, type UserDocument } from "../models/User.js";
import { signToken } from "../middleware/auth.js";
import { ApiError } from "../utils/apiError.js";

export async function startSession(user: UserDocument) {
  const sid = randomUUID();
  const token = signToken({ sub: String(user._id), role: user.role, sid });
  // A concurrent password reset must prevent issuing a stale session.
  const result = await User.updateOne(
    { _id: user._id, status: "active", passwordHash: user.passwordHash },
    { $push: { sessions: { $each: [sid], $slice: -10 } } },
  );
  if (!result.matchedCount) throw new ApiError(401, "Please sign in again");
  return { token, user: toPublicUser(user) };
}

export async function login(email: string, password: string) {
  const user = await User.findOne({ email }).select("+passwordHash");
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new ApiError(401, "Invalid email or password");
  }
  if (user.status !== "active") throw new ApiError(403, "Account is suspended");
  return startSession(user);
}

export async function changePassword(userId: string, current: string, next: string) {
  const user = await User.findById(userId).select("+passwordHash");
  if (!user || Buffer.byteLength(current) > 72 || !(await bcrypt.compare(current, user.passwordHash))) {
    throw new ApiError(400, "Current password is incorrect");
  }
  if (current === next) throw new ApiError(400, "Choose a different password");
  const passwordHash = await User.hashPassword(next);
  const result = await User.updateOne(
    { _id: userId, passwordHash: user.passwordHash, status: "active" },
    { $set: { passwordHash, sessions: [] } },
  );
  if (!result.matchedCount) throw new ApiError(401, "Please sign in again");
}
