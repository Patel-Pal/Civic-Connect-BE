import { Router, type Request, type RequestHandler } from "express";
import bcrypt from "bcryptjs";
import { rateLimit } from "express-rate-limit";
import { body, validationResult } from "express-validator";
import { requireAuth } from "../middleware/auth.js";
import { login, startSession, changePassword } from "../services/auth.service.js";
import { User, toPublicUser } from "../models/User.js";
import { ApiError } from "../utils/apiError.js";

export const authRouter = Router();
const message = { error: "Too many attempts. Try again later." };
authRouter.use(rateLimit({ windowMs: 60000, limit: 60, message }));
const registrations = rateLimit({
  windowMs: 600000, limit: 5, message,
  skip: req => !validationResult(req).isEmpty(),
  keyGenerator: req => String(req.body?.email).trim().toLowerCase().slice(0, 254),
});
const email = body("email").isString().trim().isLength({ max: 254 }).isEmail().toLowerCase();
const password = (key: string) => body(key).isString().bail()
  .custom(value => value.length >= 8 && Buffer.byteLength(value) <= 72);
const strongPassword = (key: string) => password(key)
  .matches(/[A-Z]/).matches(/[a-z]/).matches(/[0-9]/).matches(/[^a-zA-Z0-9\s]/);

function handle(action: (req: Request) => Promise<unknown>): RequestHandler {
  return async (req, res, next) => {
    try {
      const [error] = validationResult(req).array({ onlyFirstError: true });
      if (error) {
        const field = error.type === "field" ? error.path : "";
        if (field === "password" || field === "newPassword") {
          throw new ApiError(400, "Use at least 8 characters with uppercase, lowercase, a number and a symbol (72 bytes maximum).");
        }
        throw new ApiError(400, "Check your " + field);
      }
      const data = await action(req);
      res.json({ success: true, data: data ?? {} });
    } catch (err) {
      next(err);
    }
  };
}

authRouter.post("/register", email, strongPassword("password"),
  body("name").isString().trim().isLength({ min: 2, max: 120 }), registrations,
  handle(async ({ body: b }) => {
    const passwordHash = await User.hashPassword(b.password);
    const user = await User.create({ email: b.email, name: b.name, passwordHash });
    return startSession(user);
  }));
authRouter.post("/login", email, password("password"),
  handle(({ body: b }) => login(b.email, b.password)));
authRouter.post("/change-password", requireAuth,
  body("currentPassword").isString().bail().notEmpty().isLength({ max: 72 }),
  strongPassword("newPassword"),
  handle(req => changePassword(req.userId!, req.body.currentPassword, req.body.newPassword)));
authRouter.get("/me", requireAuth, handle(async req =>
  toPublicUser(await User.findById(req.userId).orFail())));
authRouter.post("/logout", requireAuth, handle(async req => {
  await User.updateOne({ _id: req.userId }, { $pull: { sessions: req.sessionId } });
}));
authRouter.post("/change-password", requireAuth, password("currentPassword"), strongPassword("newPassword"),
  handle(async ({ body: b, userId }) => {
    const user = await User.findById(userId).select("+passwordHash").orFail();
    if (!(await bcrypt.compare(b.currentPassword, user.passwordHash))) {
      throw new ApiError(400, "Current password is incorrect");
    }
    // Revoking every session forces a fresh sign-in everywhere, like a password reset.
    await User.updateOne({ _id: user._id }, { passwordHash: await User.hashPassword(b.newPassword), sessions: [] });
  }));
