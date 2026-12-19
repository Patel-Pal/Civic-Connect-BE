/**
 * Loads demo data: users, issues around Ahmedabad and Surat, supports, follows,
 * alert places and the alerts they trigger. Safe to run repeatedly. It only
 * replaces data that belongs to the demo accounts below.
 *
 *   npm run seed
 *
 * Every demo account uses the password in SEED_PASSWORD (default Demo@1234).
 */
import mongoose from "mongoose";
import { connectDb } from "../db/mongoose.js";
import { Alert } from "../models/Alert.js";
import { AlertSettings } from "../models/AlertSettings.js";
import { AlertPlace } from "../models/AlertPlace.js";
import { Issue } from "../models/Issue.js";
import { IssueFollow, IssueSupport } from "../models/IssueLinks.js";
import { User } from "../models/User.js";
import { changeStatus, createIssue, setFollow, setSupport } from "../services/issue.service.js";
import type { Category, Severity, Status } from "../utils/categories.js";

if (process.env.NODE_ENV === "production" && !process.argv.includes("--force")) {
  console.error("Refusing to seed demo data in production. Pass --force to override.");
  process.exit(1);
}

const PASSWORD = process.env.SEED_PASSWORD ?? "Demo@1234";
const DOMAIN = "civicconnect.demo";
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600000);

const people = [
  { key: "asha", name: "Asha Patel", role: "citizen" },
  { key: "ravi", name: "Ravi Shah", role: "citizen" },
  { key: "meera", name: "Meera Desai", role: "citizen" },
  { key: "officer", name: "Officer Kiran Joshi", role: "officer" },
  { key: "moderator", name: "Moderator Neha Rao", role: "moderator" },
  ...[1, 2, 3, 4, 5, 6].map(n => ({ key: `resident${n}`, name: `Demo Resident ${n}`, role: "citizen" })),
] as const;

interface Demo {
  by: string;
  title: string;
  description: string;
  address: string;
  category: Category;
  lat: number;
  lng: number;
  ageHours: number;
  steps: Status[];
  supporters: number;
  severity?: Severity;
  danger?: boolean;
}

const issues: Demo[] = [
  { by: "asha", title: "Deep pothole near Law Garden", description: "Asphalt depression slowing two-wheeler traffic along the left lane.", address: "Law Garden Road, Ellisbridge, Ahmedabad", category: "pothole", lat: 23.0258, lng: 72.5609, ageHours: 2, steps: [], supporters: 7 },
  { by: "meera", title: "Overflowing garbage bin near crossroads", description: "Municipal bin beside Navrangpura bus stand has overflowed onto the service lane.", address: "CG Road, Navrangpura, Ahmedabad", category: "garbage", lat: 23.0348, lng: 72.5602, ageHours: 1, steps: ["in_progress"], supporters: 8 },
  { by: "ravi", title: "Streetlight out near Vastrapur Lake", description: "Two consecutive LED poles along the lakefront walkway remain unlit after dusk.", address: "Vastrapur Lake Promenade, Ahmedabad", category: "street_lights", lat: 23.0384, lng: 72.5299, ageHours: 3, steps: ["in_progress", "repair_submitted"], supporters: 5 },
  { by: "meera", title: "Water pipe leaking on Jodhpur Cross Road", description: "Continuous leak flooding the left lane since morning.", address: "Jodhpur Cross Road, Satellite, Ahmedabad", category: "water_leakage", lat: 23.0262, lng: 72.5177, ageHours: 5, steps: [], supporters: 4 },
  { by: "ravi", title: "Blocked storm drain near Kankaria", description: "Drain grate is clogged with plastic and water pools after light rain.", address: "Kankaria Lakefront Road, Maninagar, Ahmedabad", category: "drainage", lat: 22.9962, lng: 72.603, ageHours: 26, steps: ["in_progress"], supporters: 6 },
  { by: "asha", title: "Road cave-in at Thaltej Cross Road", description: "Section of road has sunk about 30 cm near the signal.", address: "SG Highway, Thaltej, Ahmedabad", category: "pothole", lat: 23.0499, lng: 72.5023, ageHours: 72, steps: [], supporters: 9, severity: "critical", danger: true },
  { by: "ravi", title: "Fallen tree branch blocking footpath", description: "Large branch fell during last night's wind and blocks pedestrians.", address: "100 Feet Road, Prahlad Nagar, Ahmedabad", category: "tree", lat: 23.012, lng: 72.5108, ageHours: 144, steps: ["in_progress", "repair_submitted", "resolved"], supporters: 3 },
  { by: "meera", title: "Water supply cut tomorrow 10am to 2pm", description: "Maintenance of the main line will interrupt supply in Navrangpura.", address: "University Road, Navrangpura, Ahmedabad", category: "notice", lat: 23.0365, lng: 72.5611, ageHours: 4, steps: [], supporters: 2 },
  { by: "ravi", title: "Transformer sparking near Vastrapur garden", description: "Sparks and a burning smell reported from the roadside transformer.", address: "IIM Road, Vastrapur, Ahmedabad", category: "lighting", lat: 23.039, lng: 72.529, ageHours: 240, steps: ["in_progress", "disputed"], supporters: 6 },
  { by: "meera", title: "Garbage pile on Anand Mahal Road", description: "Waste has not been collected for three days.", address: "Anand Mahal Road, Adajan, Surat", category: "garbage", lat: 21.1986, lng: 72.7906, ageHours: 1, steps: [], supporters: 3 },
  { by: "ravi", title: "New pothole on Hazira Road", description: "Fresh pothole after yesterday's rain near the bus stop.", address: "Hazira Road, Adajan, Surat", category: "pothole", lat: 21.193, lng: 72.785, ageHours: 2, steps: [], supporters: 4 },
  { by: "meera", title: "Streetlight flickering on LP Savani Road", description: "The new lamp turns on and off every few seconds.", address: "LP Savani Road, Adajan, Surat", category: "street_lights", lat: 21.196, lng: 72.788, ageHours: 6, steps: ["in_progress"], supporters: 2 },
  { by: "ravi", title: "Pipeline leak near Dumas Road", description: "Clean water is running down the road from a cracked joint.", address: "Dumas Road, Piplod, Surat", category: "water_leakage", lat: 21.168, lng: 72.779, ageHours: 30, steps: [], supporters: 5 },
  { by: "meera", title: "Overflowing drain after rain", description: "Drain overflows onto the road even after short showers.", address: "Canal Road, Adajan, Surat", category: "drainage", lat: 21.201, lng: 72.793, ageHours: 50, steps: ["in_progress", "repair_submitted"], supporters: 3 },
];

async function main() {
  await connectDb();
  const hash = await User.hashPassword(PASSWORD);

  // Remove earlier demo data so the script can be run again.
  const emails = people.map(p => `${p.key}@${DOMAIN}`);
  const existing = await User.find({ email: { $in: emails } }).select("_id").lean();
  const ids = existing.map(u => u._id);
  const owned = await Issue.find({ reporterId: { $in: ids } }).select("_id").lean();
  const issueIds = owned.map(i => i._id);
  await Promise.all([
    Alert.deleteMany({ $or: [{ userId: { $in: ids } }, { issueId: { $in: issueIds } }] }),
    AlertSettings.deleteMany({ userId: { $in: ids } }),
    AlertPlace.deleteMany({ userId: { $in: ids } }),
    IssueSupport.deleteMany({ $or: [{ userId: { $in: ids } }, { issueId: { $in: issueIds } }] }),
    IssueFollow.deleteMany({ $or: [{ userId: { $in: ids } }, { issueId: { $in: issueIds } }] }),
    Issue.deleteMany({ _id: { $in: issueIds } }),
  ]);
  await User.deleteMany({ _id: { $in: ids } });
  if ((await Issue.countDocuments()) === 0) {
    await mongoose.connection.collection("counters").deleteOne({ _id: "issue" as never });
  }

  const users = new Map<string, string>();
  for (const p of people) {
    const user = await User.create({
      name: p.name,
      email: `${p.key}@${DOMAIN}`,
      passwordHash: hash,
      role: p.role,
      assuranceTier: p.role === "citizen" ? "basic" : "verified",
    });
    users.set(p.key, String(user._id));
  }
  const uid = (key: string) => users.get(key)!;

  // Alert places first, so new issues generate alerts like they would live.
  await AlertPlace.create([
    { userId: uid("asha"), label: "Home", areaSubtitle: "Near Vastrapur Lake", location: { type: "Point", coordinates: [72.5293, 23.0387] }, radiusMeters: 500 },
    { userId: uid("asha"), label: "Work", areaSubtitle: "Navrangpura, Ahmedabad", location: { type: "Point", coordinates: [72.5611, 23.0365] }, radiusMeters: 800 },
    { userId: uid("ravi"), label: "Home", areaSubtitle: "Near LP Savani Road, Adajan", location: { type: "Point", coordinates: [72.7906, 21.1986] }, radiusMeters: 1000 },
  ]);

  const residents = people.filter(p => p.key.startsWith("resident")).map(p => p.key);
  const supporterPool = ["asha", "ravi", "meera", ...residents];
  const created: { id: string; demo: Demo }[] = [];
  for (const demo of issues) {
    const issue = await createIssue({
      title: demo.title,
      description: demo.description,
      category: demo.category,
      latitude: demo.lat,
      longitude: demo.lng,
      address: demo.address,
      reporterId: uid(demo.by),
      createdAt: hoursAgo(demo.steps.length ? Math.min(demo.ageHours, 47) : demo.ageHours),
      severity: demo.severity,
      dangerToLife: demo.danger,
    });
    created.push({ id: String(issue._id), demo });
  }

  for (const { id, demo } of created) {
    for (const status of demo.steps) await changeStatus(id, uid("officer"), status, status === "resolved" ? "Demo repair confirmed by the maintenance crew" : undefined);
    for (const key of supporterPool.slice(0, demo.supporters)) await setSupport(id, uid(key), true);
  }

  const follow = (user: string, ...indexes: number[]) =>
    Promise.all(indexes.map(i => setFollow(created[i].id, uid(user), true)));
  await follow("asha", 1, 2, 8);
  await follow("ravi", 9, 11);
  await follow("meera", 0);

  console.log(`Seeded ${people.length} users, ${created.length} issues.`);
  console.log(`Sign in with any of these (password: ${PASSWORD}):`);
  for (const p of people.slice(0, 5)) console.log(`  ${p.role.padEnd(9)} ${p.key}@${DOMAIN}`);
  await mongoose.disconnect();
}

main().catch(async err => {
  console.error("Seed failed:", err);
  await mongoose.disconnect();
  process.exit(1);
});
