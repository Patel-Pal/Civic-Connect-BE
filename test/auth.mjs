import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import express from "express";
import mongoose from "mongoose";

test("direct signup, logout, login, password change and revocation", async t => {
  const db = await MongoMemoryServer.create({ binary: { version: "8.0.12" } });
  t.after(async () => { await mongoose.disconnect(); await db.stop(); });
  Object.assign(process.env, {
    MONGODB_URI: db.getUri(), JWT_SECRET: randomBytes(32).toString("hex"),
    NODE_ENV: "test",
  });
  await mongoose.connect(process.env.MONGODB_URI);
  const { authRouter } = await import("../dist/routes/auth.routes.js");
  const { errorHandler } = await import("../dist/middleware/errorHandler.js");
  const app = express();
  app.use(express.json(), authRouter, errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise(resolve => server.once("listening", resolve));
  const email = "resident@example.org";
  const password = "Sample!123";
  const newPassword = "Other!123";
  async function call(path, body, status = 200, token = "") {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/" + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: body && JSON.stringify({ email, ...body }),
    });
    const result = await response.json();
    assert.equal(response.status, status, path + " " + (result.error ?? ""));
    return result.data;
  }
  await call("register", {name: "Asha", password: "short"}, 400);
  const {token, user} = await call("register", {name: "Asha", password});
  assert.ok(token);
  for (const route of ["verify-otp", "resend-otp", "forgot-password", "reset-password"]) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/" + route, {method: "POST"});
    assert.equal(response.status, 404);
  }
  assert.equal(user.email, email);
  assert.equal(user.passwordHash, undefined);
  assert.equal((await call("me", null, 200, token)).name, "Asha");
  await call("logout", {}, 200, token);
  await call("me", null, 401, token);
  await call("register", {name: "Asha", password}, 409);
  const session = await call("login", {password});
  const change = { currentPassword: password, newPassword };
  await call("change-password", change, 401);
  await call("change-password", {...change, currentPassword: "wrong"}, 400, session.token);
  const other = await call("login", {password});
  await call("change-password", change, 200, session.token);
  await call("me", null, 401, other.token);
  await call("me", null, 401, session.token);
  await call("login", {password}, 401);
  await call("login", {password: newPassword});
});
