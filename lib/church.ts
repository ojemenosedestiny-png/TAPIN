/**
 * TapIn for Churches: families, rooms and services. Pure helpers, unit tested.
 *
 * Children are students, parents are guardians and family cards are pickup people (see the migration), so only
 * what is special to a church lives here.
 */
import { z } from "zod";
import { normaliseNgPhone } from "@/lib/phone";

/* ------------------------------------------------------------------ ages and rooms */

export const MAX_CHILD_AGE = 17;

/** Whole months from a date of birth to a day (both YYYY-MM-DD). Negative if not born yet. */
export function ageInMonths(dob: string, on: string): number {
  const [by, bm, bd] = dob.split("-").map(Number) as [number, number, number];
  const [y, m, d] = on.split("-").map(Number) as [number, number, number];
  return (y - by) * 12 + (m - bm) - (d < bd ? 1 : 0);
}

/** "7 months", "1 year", "18 months", "6 years". */
export function ageText(months: number): string {
  if (months < 0) return "not born yet";
  const inMonths = months < 24 && months !== 12;
  const n = inMonths ? months : Math.floor(months / 12);
  return `${n} ${inMonths ? "month" : "year"}${n === 1 ? "" : "s"}`;
}

export type Room = { id: string; name: string; min_age_months: number; max_age_months: number; capacity: number };

/** The form is in whole years, both ends included: 0 to 2 is every child until their third birthday. */
export function yearsToMonths(from: number, to: number): { min_age_months: number; max_age_months: number } {
  return { min_age_months: from * 12, max_age_months: (to + 1) * 12 - 1 };
}
export function roomYears(r: Pick<Room, "min_age_months" | "max_age_months">): { from: number; to: number } {
  return { from: Math.floor(r.min_age_months / 12), to: Math.floor(r.max_age_months / 12) };
}
export function roomAgesText(r: Pick<Room, "min_age_months" | "max_age_months">): string {
  const { from, to } = roomYears(r);
  return from === to ? `Age ${from}` : `Ages ${from} to ${to}`;
}

/** The room for a child of this age. Where rooms overlap, the one with the narrowest age range. */
export function roomForAge<R extends Room>(rooms: readonly R[], months: number): R | null {
  const span = (r: Room) => r.max_age_months - r.min_age_months;
  return rooms
    .filter((r) => months >= r.min_age_months && months <= r.max_age_months)
    .sort((a, b) => span(a) - span(b) || a.name.localeCompare(b.name))[0] ?? null;
}

/** Ages between the youngest and oldest room that no room covers, e.g. ["3 to 5"]. */
export function ageGaps(rooms: readonly Room[]): string[] {
  const gaps: string[] = [];
  let next: number | null = null;
  for (const r of [...rooms].sort((a, b) => a.min_age_months - b.min_age_months)) {
    if (next !== null && r.min_age_months > next) {
      const from = Math.floor(next / 12), to = Math.floor((r.min_age_months - 1) / 12);
      gaps.push(from === to ? String(from) : `${from} to ${to}`);
    }
    next = Math.max(next ?? 0, r.max_age_months + 1);
  }
  return gaps;
}

export const roomSchema = z.object({
  name: z.string().trim().min(2, "Enter the room's name.").max(40),
  from: z.coerce.number({ message: "Choose an age." }).int().min(0).max(MAX_CHILD_AGE),
  to: z.coerce.number({ message: "Choose an age." }).int().min(0).max(MAX_CHILD_AGE),
  capacity: z.coerce.number({ message: "Enter a number." }).int("Enter a whole number.").min(1, "At least 1 child.").max(1000, "At most 1,000."),
}).refine((r) => r.from <= r.to, { message: "The oldest age can't be below the youngest.", path: ["to"] });

/* ------------------------------------------------------------------ services */

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time.");
const realDate = (d: string) => {
  const t = new Date(`${d}T12:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};

export const serviceSchema = z.object({
  name: z.string().trim().min(2, "Enter the service's name.").max(60),
  repeat: z.enum(["weekly", "once"]),
  weekday: z.coerce.number().int().min(1).max(7).optional(),
  on_date: z.string().optional(),
  checkin_opens_at: time,
  starts_at: time,
  ends_at: time,
}).superRefine((s, ctx) => {
  if (s.repeat === "weekly" && !s.weekday) ctx.addIssue({ code: "custom", path: ["weekday"], message: "Choose a day." });
  if (s.repeat === "once" && !realDate(s.on_date ?? "")) ctx.addIssue({ code: "custom", path: ["on_date"], message: "Choose a date." });
  if (s.checkin_opens_at > s.starts_at) ctx.addIssue({ code: "custom", path: ["checkin_opens_at"], message: "Check-in must open before the service starts." });
  if (s.ends_at === s.starts_at) ctx.addIssue({ code: "custom", path: ["ends_at"], message: "The end must differ from the start." });
}).transform((s) => ({
  name: s.name,
  weekday: s.repeat === "weekly" ? s.weekday! : null,
  on_date: s.repeat === "once" ? s.on_date! : null,
  checkin_opens_at: s.checkin_opens_at, starts_at: s.starts_at, ends_at: s.ends_at,
}));

/** "08:00:00" → "8:00 am". */
export function clock(t: string): string {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
export function longDate(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
/** "Every Sunday", or the date of a one-off. */
export function serviceDay(s: { weekday: number | null; on_date: string | null }): string {
  return s.weekday ? `Every ${WEEKDAYS[s.weekday - 1]}` : s.on_date ? longDate(s.on_date) : "";
}

/* ------------------------------------------------------------------ families */

const personName = (what: string) => z.string({ message: what }).trim().min(2, what).max(80);
const phone = z.string({ message: "Enter a phone number." }).trim().max(20).transform((v, ctx) => {
  const n = normaliseNgPhone(v);
  if (n) return n;
  ctx.addIssue({ code: "custom", message: "Enter a Nigerian WhatsApp number, e.g. 0803 123 4567." });
  return z.NEVER;
});
// nullish: a saved form is read through the same rules again when the church approves it.
const optionalText = (max: number) => z.string().trim().max(max, `At most ${max} characters.`).nullish().transform((v) => v || null);

export const parentSchema = z.object({
  name: personName("Enter the parent's name."),
  phone,
  relationship: optionalText(40),
});

export const childSchema = z.object({
  first_name: z.string({ message: "Enter a first name." }).trim().min(1, "Enter a first name.").max(60),
  last_name: z.string({ message: "Enter a surname." }).trim().min(1, "Enter a surname.").max(60),
  date_of_birth: z.string({ message: "Enter a date of birth." }).refine((d) => {
    if (!realDate(d)) return false;
    const months = ageInMonths(d, new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)); // it may already be tomorrow in Nigeria
    return months >= 0 && months < (MAX_CHILD_AGE + 1) * 12;
  }, `Enter the date of birth of a child aged 0 to ${MAX_CHILD_AGE}.`),
  allergy_note: optionalText(200),
  medical_note: optionalText(500),
  photo_ok: z.boolean().optional().transform((v) => v === true),
});

export const familySchema = z.object({
  family_name: personName("Enter the family name."),
  first_timer: z.boolean().optional().transform((v) => v === true),
  parents: z.array(parentSchema, { message: "Add at least one parent." }).min(1, "Add at least one parent.").max(4, "At most 4 parents or guardians."),
  children: z.array(childSchema, { message: "Add at least one child." }).min(1, "Add at least one child.").max(12, "At most 12 children."),
}).superRefine((f, ctx) => {
  const seen = new Set<string>();
  f.parents.forEach((p, i) => {
    if (seen.has(p.phone)) ctx.addIssue({ code: "custom", path: ["parents", i, "phone"], message: "Each parent needs their own number." });
    seen.add(p.phone);
  });
});
export type FamilyInput = z.infer<typeof familySchema>;

/** The form sends its rows as one JSON field. Anything malformed reads as an empty form. */
export function parseFamilyForm(raw: unknown) {
  let data: unknown = {};
  if (typeof raw === "string" && raw.length <= 30_000) {
    try { data = JSON.parse(raw); } catch { /* not JSON: every field is reported missing */ }
  }
  return familySchema.safeParse(data);
}

/** The secret part of the registration poster's link. */
export const JOIN_CODE = /^[A-Za-z0-9_-]{12,40}$/;
