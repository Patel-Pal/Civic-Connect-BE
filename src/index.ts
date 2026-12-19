import { closeExpiredVotes } from "./services/issue.service.js";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { connectDb } from "./db/mongoose.js";

async function main() {
  await connectDb();
  const sweep = async () => {
    try { await closeExpiredVotes(); } catch(error) { console.error('Voting sweep failed', error); }
    finally { setTimeout(sweep,60000).unref(); }
  };
  await sweep();
  createApp().listen(env.port, () => {
    console.log(`API listening on http://localhost:${env.port}`);
  });
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
