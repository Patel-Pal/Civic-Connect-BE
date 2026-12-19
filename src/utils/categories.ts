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

export const SEVERITIES = ["low", "moderate", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const SEVERITY_LABELS: Record<Severity, string> = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  critical: "Critical",
};

/** Higher is more serious. Used for sorting and comparisons. */
export const SEVERITY_RANK: Record<Severity, number> = {
  low: 0,
  moderate: 1,
  high: 2,
  critical: 3,
};

/** Severity used when the reporter does not choose one. */
export const DEFAULT_SEVERITY: Record<Category, Severity> = {
  pothole: "moderate",
  garbage: "low",
  water_leakage: "moderate",
  street_lights: "moderate",
  lighting: "high",
  drainage: "moderate",
  tree: "moderate",
  notice: "low",
  other: "low",
};

export function normalizeSeverity(raw: unknown): Severity | null {
  const value = String(raw ?? "").trim().toLowerCase();
  return (SEVERITIES as readonly string[]).includes(value) ? (value as Severity) : null;
}

/**
 * Severity a new report starts with. "Anyone in danger" raises it to at least
 * high. Only the reporter's explicit choice can make it critical.
 */
export function initialSeverity(category: Category, chosen?: Severity | null, dangerToLife = false): Severity {
  const base = chosen ?? DEFAULT_SEVERITY[category];
  return dangerToLife && SEVERITY_RANK[base] < SEVERITY_RANK.high ? "high" : base;
}
