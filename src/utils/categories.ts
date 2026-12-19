export const CATEGORIES = [
  "pothole",
  "garbage",
  "water_leakage",
  "street_lights",
  "lighting",
  "drainage",
  "tree",
  "notice",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const STATUSES = [
  "open",
  "in_progress",
  "repair_submitted",
  "resolved",
  "unconfirmed",
  "disputed",
] as const;
export type Status = (typeof STATUSES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  pothole: "Pothole",
  garbage: "Garbage",
  water_leakage: "Water Leakage",
  street_lights: "Street Lights",
  lighting: "Lighting",
  drainage: "Drainage",
  tree: "Plant/Tree Issues",
  notice: "Notice",
  other: "Other",
};

export const STATUS_LABELS: Record<Status, string> = {
  open: "Open",
  in_progress: "In Progress",
  repair_submitted: "Repair submitted",
  resolved: "Resolved",
  unconfirmed: "Unconfirmed",
  disputed: "Disputed",
};

const CATEGORY_ALIASES: Record<string, Category> = {
  pothole: "pothole",
  potholes: "pothole",
  garbage: "garbage",
  waste: "garbage",
  water: "water_leakage",
  water_leak: "water_leakage",
  water_leakage: "water_leakage",
  street_light: "street_lights",
  street_lights: "street_lights",
  streetlight: "street_lights",
  streetlights: "street_lights",
  lighting: "lighting",
  lightning: "lighting",
  power: "lighting",
  drain: "drainage",
  drainage: "drainage",
  street_drainage: "drainage",
  tree: "tree",
  plant: "tree",
  plant_tree: "tree",
  plant_tree_issues: "tree",
  notice: "notice",
  notices: "notice",
  other: "other",
};

const STATUS_ALIASES: Record<string, Status> = {
  open: "open",
  reported: "open",
  in_progress: "in_progress",
  repair_submitted: "repair_submitted",
  resolved: "resolved",
  unconfirmed: "unconfirmed",
  disputed: "disputed",
};

// Turns "waterLeakage", "Water Leakage" and "water-leakage" into "water_leakage".
function key(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/[\s/-]+/g, "_")
    .toLowerCase();
}

export function normalizeCategory(raw: unknown): Category | null {
  return CATEGORY_ALIASES[key(raw)] ?? null;
}

export function normalizeStatus(raw: unknown): Status | null {
  return STATUS_ALIASES[key(raw)] ?? null;
}
