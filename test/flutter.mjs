import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const uploads=fs.mkdtempSync(path.join(os.tmpdir(),"cc-live-"));
import mongoose from "mongoose";

const db = await MongoMemoryServer.create({ binary: { version: "8.0.12" } });
let server;
try {
  Object.assign(process.env, {
    MONGODB_URI: db.getUri(), JWT_SECRET: randomBytes(32).toString("hex"),
    NODE_ENV: "test", UPLOAD_DIR:uploads,
  });
  await mongoose.connect(process.env.MONGODB_URI);
  const { createApp } = await import("../dist/app.js");
  const { Issue } = await import('../dist/models/Issue.js');
  const past = new Date(Date.now() - 9 * 86400000);
  await Issue.create({code:'CC-99001',title:'Closed test report',category:'other',status:'resolved',
    location:{type:'Point',coordinates:[77,12]},reporterId:new mongoose.Types.ObjectId(),
    closedAt:past, result:'superseded',history:[{title:'Resolved',status:'resolved',at:past}]});
  const app = createApp();
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/api";
  const child = spawn("flutter test --no-pub --dart-define=BASE_URL=" + url + " test/live_auth.dart -r expanded", {
    cwd: process.env.FRONTEND_DIR ?? "../frontend",
    shell: true, stdio: "inherit",
  });
  const [status] = await once(child, "exit");
  process.exitCode = status ?? 1;
} finally {
  server?.close();
  await mongoose.disconnect();
  await db.stop();
  fs.rmSync(uploads,{recursive:true,force:true});
}
