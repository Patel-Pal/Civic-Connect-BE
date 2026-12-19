import path from "node:path";
import dotenv from "dotenv";

dotenv.config();

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value;
}

export const env = {
  port: Number(process.env.PORT ?? 4000),
  mongodbUri: required("MONGODB_URI"),
  jwtSecret: required("JWT_SECRET"),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "7d",
  corsOrigin: process.env.CORS_ORIGIN ?? "*",
  /** Where uploaded issue photos are stored. */
  uploadDir: path.resolve(process.env.UPLOAD_DIR ?? "uploads"),
  /** Public origin used in photo links. Defaults to the request host. */
  publicBaseUrl: process.env.PUBLIC_BASE_URL,
  /** "Absent" votes that flag a reported issue for officer review. */
  absentReviewThreshold: Math.max(1, Number(process.env.ABSENT_REVIEW_THRESHOLD) || 3),
  /** "Present" votes that verify a reporter's critical severity without an officer. */
  criticalConfirmations: Math.max(1, Number(process.env.CRITICAL_CONFIRMATIONS) || 2),
  /** "Present" votes that make a report "community verified". */
  communityVerifiedThreshold: Math.max(1, Number(process.env.COMMUNITY_VERIFIED_THRESHOLD) || 3),
};