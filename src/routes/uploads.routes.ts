import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import { env } from "../config/env.js";
import { requireAuth } from "../middleware/auth.js";
import { ApiError } from "../utils/apiError.js";
import { baseUrl } from "../utils/http.js";

export const uploadsRouter = Router();

const MAX_BYTES = 5 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
});

/** Detects the real image type from magic bytes. The client's content type is not trusted. */
function sniff(buffer: Buffer): "jpg" | "png" | "webp" | null {
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpg";
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "png";
  }
  if (
    buffer.length > 12 &&
    buffer.subarray(0, 4).toString("latin1") === "RIFF" &&
    buffer.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

uploadsRouter.post(
  "/",
  requireAuth,
  rateLimit({
    windowMs: 3600000,
    limit: 40,
    message: { success: false, error: "Too many uploads. Try again later." },
    keyGenerator: req => req.userId ?? "anonymous",
  }),
  (req, res, next) => {
    upload.single("photo")(req, res, err => {
      if (err instanceof multer.MulterError) {
        return next(
          err.code === "LIMIT_FILE_SIZE"
            ? new ApiError(413, "Photo is too large (5 MB maximum)")
            : new ApiError(400, "Send one image in the photo field"),
        );
      }
      next(err);
    });
  },
  async (req, res, next) => {
    try {
      if (!req.file) throw new ApiError(400, "Send one image in the photo field");
      const bytes=req.file.buffer;
      const mp4=bytes.length>24 && bytes.toString('ascii',4,8)==='ftyp'
        && ['mp41','mp42','isom','iso2','avc1'].includes(bytes.toString('ascii',8,12))
        && bytes.includes(Buffer.from('mdat'));
      const ext = mp4 ? 'mp4' : sniff(bytes);
      if (!ext) throw new ApiError(400, "Choose JPEG, PNG, WebP or MP4");
      const name = `${randomUUID()}.${ext}`;
      await fs.mkdir(env.uploadDir, { recursive: true });
      await fs.writeFile(path.join(env.uploadDir, name), req.file.buffer, { flag: "wx" });
      const imagePath = `/uploads/${name}`;
      res.status(201).json({
        success: true,
        data: { imageUrl: baseUrl(req, env.publicBaseUrl) + imagePath, path: imagePath },
      });
    } catch (err) {
      next(err);
    }
  },
);
