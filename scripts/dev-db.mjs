// Starts a local MongoDB on 127.0.0.1:27017 for development when no MongoDB
// is installed. Data is kept in backend/.mongo-data between runs.
import fs from "node:fs";
import { MongoMemoryServer } from "mongodb-memory-server-core";

fs.mkdirSync(".mongo-data", { recursive: true });
const db = await MongoMemoryServer.create({
  binary: { version: "8.0.12" },
  instance: { port: 27017, ip: "127.0.0.1", dbPath: ".mongo-data", storageEngine: "wiredTiger" },
});
console.log("MongoDB ready: mongodb://127.0.0.1:27017/civic_connect");
console.log("Press Ctrl+C to stop.");
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await db.stop();
    process.exit(0);
  });
}
