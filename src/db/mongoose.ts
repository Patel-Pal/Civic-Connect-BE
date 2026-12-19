import { mkdirSync } from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { env } from "../config/env.js";

let memoryServer: { stop: () => Promise<boolean> } | null = null;

function isLocalMongoUri(uri: string): boolean {
  return uri.includes("127.0.0.1") || uri.includes("localhost");
}

async function startEmbeddedDevMongo(): Promise<string> {
  const { MongoMemoryServer } = await import("mongodb-memory-server-core");
  const dataDir = path.resolve(process.cwd(), ".mongodb-data");
  mkdirSync(dataDir, { recursive: true });

  let server: Awaited<ReturnType<typeof MongoMemoryServer.create>>;
  try {
    server = await MongoMemoryServer.create({
      binary: { version: "8.0.12" },
      instance: {
        dbPath: dataDir,
        storageEngine: "wiredTiger",
      },
    });
  } catch {
    server = await MongoMemoryServer.create({
      binary: { version: "8.0.12" },
    });
  }

  memoryServer = server;
  const cleanup = async () => {
    await mongoose.disconnect().catch(() => {});
    await memoryServer?.stop().catch(() => {});
  };
  process.once("SIGINT", () => {
    void cleanup().finally(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void cleanup().finally(() => process.exit(0));
  });

  return server.getUri();
}

export async function connectDb(): Promise<void> {
  mongoose.set("strictQuery", true);

  try {
    await mongoose.connect(env.mongodbUri, {
      serverSelectionTimeoutMS: 2500,
    });
    console.log("MongoDB connected");
    return;
  } catch (error) {
    const canFallback =
      process.env.NODE_ENV !== "production" && isLocalMongoUri(env.mongodbUri);
    if (!canFallback) {
      throw error;
    }

    console.warn(
      `Local MongoDB unavailable at ${env.mongodbUri}; starting embedded dev MongoDB...`,
    );
    const devUri = await startEmbeddedDevMongo();
    await mongoose.connect(devUri);
    console.log(`Embedded dev MongoDB connected (${devUri})`);
  }
}
