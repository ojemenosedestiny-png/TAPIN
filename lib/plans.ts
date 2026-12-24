/**
 * Packages (Basic, Standard, Premium) and feature switches.
 *
 * The code lists the features it implements; the database (packages, features, school_features)
 * decides which package each feature sits in and which schools have it. Edited in Platform → Pricing
 * (packages and features) and on each school (single-feature exceptions).
 * If a feature is off for a school it is hidden everywhere: menu, pages, kiosk, WhatsApp and messages.
 *
 * Schools buy features in groups called modules (modules, school_modules). The database works out what a school
 * has from its package and both kinds of switch (school_access) and refuses the rest itself. A module that isn't
 * built yet appears only in Platform, for TapIn.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type Plan = "basic" | "standard" | "premium";
export const PLANS: readonly Plan[] = ["basic", "standard", "premium"];

export const FEATURES = [
  "attendance", "pickup", "whatsapp_assistant", "monthly_reports",
  "lessons", "emergency", "photo_snap", "class_mode", "missing_child", "wrapup", "absence_chase", "pattern_alerts", "teacher_notes",
  "wallet", "fees", "briefing", "class_updates", "child_safety", "moments", "parent_portal",
  "church_checkin", "wristband_print", "call_parent", "church_reports", "hall_screen", "first_timer_followup", "staff_breaks",
  "scheme_of_work", "lesson_loop", "daily_quiz", "teacher_portal", "student_portal", "results", "cbt", "payroll", "expenses", "transport", "admissions", "website", "gallery", "portal_link",
] as const;
export type Feature = (typeof FEATURES)[number];

/** Where each feature sits when the database can't be read (matches the seed in the migration). */
export const FEATURE_PLAN: Record<Feature, Plan> = {
  attendance: "basic", pickup: "basic", whatsapp_assistant: "basic", monthly_reports: "basic",
  lessons: "standard", emergency: "standard", photo_snap: "standard", class_mode: "standard", missing_child: "standard",
  wrapup: "standard", absence_chase: "standard", pattern_alerts: "standard", teacher_notes: "standard",
  wallet: "standard", fees: "standard", parent_portal: "standard", briefing: "premium", class_updates: "standard", child_safety: "standard", moments: "premium",
  church_checkin: "basic", wristband_print: "basic", call_parent: "standard", church_reports: "standard", hall_screen: "standard", first_timer_followup: "standard", staff_breaks: "standard",
  scheme_of_work: "premium", lesson_loop: "premium", daily_quiz: "premium", teacher_portal: "standard", student_portal: "standard", results: "premium", cbt: "premium", payroll: "premium", expenses: "premium", transport: "premium", admissions: "premium", website: "standard", gallery: "premium", portal_link: "standard",
};

/** Features only churches have, and the school ones a church may use too. Matches features.kinds in the database. */
export const CHURCH_FEATURES: readonly Feature[] = ["church_checkin", "wristband_print", "call_parent", "church_reports", "hall_screen", "first_timer_followup"];
/** Features only schools have (an office never had pages for them). */
export const SCHOOL_FEATURES: readonly Feature[] = ["wallet", "fees", "parent_portal", "scheme_of_work", "lesson_loop", "daily_quiz", "teacher_portal", "student_portal", "results", "cbt", "payroll", "expenses", "transport", "admissions", "website", "gallery", "portal_link"];
/** Features only offices have. */
export const OFFICE_FEATURES: readonly Feature[] = ["staff_breaks"];
const CHURCH_SHARED: readonly Feature[] = ["attendance", "photo_snap", "emergency"];
export function featureForKind(feature: Feature, kind: string | null | undefined): boolean {
  if (OFFICE_FEATURES.includes(feature)) return kind === "organisation";
  if (SCHOOL_FEATURES.includes(feature)) return kind !== "organisation" && kind !== "church";
  return CHURCH_FEATURES.includes(feature) ? kind === "church" : kind !== "church" || CHURCH_SHARED.includes(feature);
}

export const FEATURE_LABEL: Record<Feature, string> = {
  attendance: "Gate tap in and out",
  pickup: "Safe pickup",
  whatsapp_assistant: "WhatsApp assistant",
  monthly_reports: "Monthly reports",
  lessons: "Teacher lessons",
  emergency: "Emergency roll call",
  photo_snap: "Photo at every tap",
  class_mode: "Class mode",
  missing_child: "Missing-child alerts",
  wrapup: "Daily parent wrap-up",
  absence_chase: "Absence chase",
  pattern_alerts: "Pattern alerts",
  teacher_notes: "Teacher notes",
  wallet: "Cashless wallet",
  fees: "Fees on WhatsApp",
  briefing: "Morning briefing",
  class_updates: "Class updates for parents",
  child_safety: "Child safety",
  moments: "Moments",
  parent_portal: "Parent portal",
  church_checkin: "Children's check-in",
  wristband_print: "Wristband printing",
  call_parent: "Call a parent",
  church_reports: "Pastor reports",
  hall_screen: "Hall screen",
  first_timer_followup: "First-timer follow-up",
  staff_breaks: "Stepping out",
  scheme_of_work: "Scheme of work",
  lesson_loop: "Timetable and lesson boards",
  daily_quiz: "Daily quiz",
  teacher_portal: "Teacher portal",
  student_portal: "Student portal",
  results: "Results and report cards",
  cbt: "Computer-based tests",
  payroll: "Payroll",
  expenses: "Expenses",
  transport: "Transport",
  admissions: "Admissions",
  website: "School website",
  gallery: "Media gallery",
  portal_link: "School portal link",
};

export const PLAN_LABEL: Record<Plan, string> = { basic: "Basic", standard: "Standard", premium: "Premium" };
/** What the same three packages are called for schools. Offices and churches keep the names above. */
export const SCHOOL_PLAN_LABEL: Record<Plan, string> = { basic: "Safety", standard: "Smart School", premium: "Full Automation" };
export function planLabel(plan: Plan, kind: string | null | undefined): string {
  return kind === "organisation" || kind === "church" ? PLAN_LABEL[plan] : SCHOOL_PLAN_LABEL[plan];
}

export function isPlan(v: unknown): v is Plan {
  return v === "basic" || v === "standard" || v === "premium";
}
export function isFeature(v: unknown): v is Feature {
  return typeof v === "string" && (FEATURES as readonly string[]).includes(v);
}

export function planRank(p: Plan): number {
  return PLANS.indexOf(p);
}

/** Whether a package includes a feature, with the catalogue's package for each feature. */
export function planAllows(plan: Plan, feature: Feature, featurePlan: Record<Feature, Plan> = FEATURE_PLAN): boolean {
  return planRank(plan) >= planRank(featurePlan[feature]);
}

/** What one school can use. */
export type Access = { plan: Plan; features: Record<Feature, boolean> };

/** A school's features: its package, then its single-feature exceptions on top. */
export function accessFor(plan: Plan, overrides: Partial<Record<Feature, boolean>> = {}, featurePlan: Record<Feature, Plan> = FEATURE_PLAN): Access {
  const features = Object.fromEntries(FEATURES.map((f) => [f, overrides[f] ?? planAllows(plan, f, featurePlan)])) as Record<Feature, boolean>;
  return { plan, features };
}

export function allows(access: Access, feature: Feature): boolean {
  return access.features[feature] === true;
}

/** The lowest package that includes this feature (for "part of TapIn Premium" prompts). */
export function lowestPlanFor(feature: Feature, featurePlan: Record<Feature, Plan> = FEATURE_PLAN): Plan {
  return featurePlan[feature];
}

// One answer per database client and school for a few seconds: a request that checks several features (the tap
// route checks two at once) asks the database once. Each request makes its own client, so a switch changed in
// Settings applies to the next request; the time limit covers long-lived clients (cron loops). A lookup still
// on its way is always shared. The live tests keep one client for a whole file and switch plans between checks,
// so under the test runner an answer isn't kept once it has arrived.
const ACCESS_TTL_MS = process.env.VITEST ? 0 : 5_000;
const accessCache = new WeakMap<SupabaseClient, Map<string, { at: number; done: boolean; access: Promise<Access> }>>();

/** Everything a school can use. Anything unexpected (or a database not yet updated) counts as Standard defaults. */
export async function getSchoolAccess(db: SupabaseClient, schoolId: string | null): Promise<Access> {
  if (!schoolId) return accessFor("basic");
  let mine = accessCache.get(db);
  if (!mine) accessCache.set(db, (mine = new Map()));
  const hit = mine.get(schoolId);
  if (hit && (!hit.done || Date.now() - hit.at < ACCESS_TTL_MS)) return hit.access;
  const access = loadSchoolAccess(db, schoolId);
  const entry = { at: Date.now(), done: false, access };
  mine.set(schoolId, entry);
  access.then(() => { entry.done = true; entry.at = Date.now(); }, () => { if (mine.get(schoolId) === entry) mine.delete(schoolId); });
  return access;
}

async function loadSchoolAccess(db: SupabaseClient, schoolId: string): Promise<Access> {
  const { data, error } = await db.rpc("school_access", { p_school: schoolId });
  if (error || !data) {
    // Database not updated yet: fall back to the plan column and the built-in catalogue.
    return accessFor(await getSchoolPlan(db, schoolId));
  }
  const raw = data as { plan?: unknown; features?: Record<string, unknown> };
  const plan = isPlan(raw.plan) ? raw.plan : "standard";
  const overrides: Partial<Record<Feature, boolean>> = {};
  for (const f of FEATURES) if (typeof raw.features?.[f] === "boolean") overrides[f] = raw.features[f] as boolean;
  return accessFor(plan, overrides);
}

export async function schoolHas(db: SupabaseClient, schoolId: string | null, feature: Feature): Promise<boolean> {
  return allows(await getSchoolAccess(db, schoolId), feature);
}

/** The school's package. Anything unexpected counts as Standard (the package every existing school is on). */
export async function getSchoolPlan(db: SupabaseClient, schoolId: string | null): Promise<Plan> {
  if (!schoolId) return "basic";
  const { data, error } = await db.from("schools").select("plan").eq("id", schoolId).maybeSingle();
  if (error || !data) return "standard";
  return isPlan(data.plan) ? data.plan : "standard";
}
