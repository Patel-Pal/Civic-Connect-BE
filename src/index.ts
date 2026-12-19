import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { connectDb } from "./db/mongoose.js";

async function main() {
  await connectDb();
  createApp().listen(env.port, () => {
    console.log(`API listening on http://localhost:${env.port}`);
  });
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
