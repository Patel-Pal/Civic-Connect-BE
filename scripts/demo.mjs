// Standalone local demo. Never seed a database from the developer's .env.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import mongoose from 'mongoose';

const directory = path.resolve('.mongo-data/demo');
fs.mkdirSync(directory, { recursive: true });
const key = path.join(directory, 'session-key');
if (!fs.existsSync(key)) fs.writeFileSync(key, randomBytes(32).toString('hex'), { mode: 0o600 });
const db = await MongoMemoryServer.create({
  binary: { version: '8.0.12' },
  instance: { ip: '127.0.0.1', dbPath: directory, storageEngine: 'wiredTiger' },
});
Object.assign(process.env, {
  NODE_ENV: 'development', MONGODB_URI: db.getUri('civic_demo'),
  JWT_SECRET: fs.readFileSync(key, 'utf8'), PORT: '4000',
  PUBLIC_BASE_URL: 'http://127.0.0.1:4000', UPLOAD_DIR: path.resolve('uploads/demo'),
  SEED_PASSWORD: 'Demo@1234',
});
let server;
async function stop() {
  server?.close();
  await mongoose.disconnect();
  await db.stop();
}
try {
  await mongoose.connect(process.env.MONGODB_URI);
  if (!(await mongoose.connection.collection('users').countDocuments())) {
    execFileSync(process.execPath, ['dist/scripts/seed.js'], { stdio: 'inherit' });
  }
  const { createApp } = await import('../dist/app.js');
  server = createApp().listen(4000, '127.0.0.1', () => {
    console.log('Local demo ready at http://127.0.0.1:4000/api. Press Ctrl+C to stop.');
  });
  server.on('error', async error => { console.error(error.message); await stop(); process.exitCode = 1; });
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, stop);
} catch (error) {
  await stop();
  throw error;
}
