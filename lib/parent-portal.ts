/**
 * The parent portal's announcements and messages, and the per-child pages: checks and small rules that need no
 * database. The server code is in parent-portal-server.ts (parents) and messages-server.ts (staff).
 */
import { z } from "zod";

export type Recipient = "class_teacher" | "office";
export const RECIPIENT_LABEL: Record<Recipient, string> = { class_teacher: "Class teacher", office: "School office" };

const text = (min: number, max: number, what: string) =>
  z.string().transform((s) => s.trim().replace(/\r\n/g, "\n")).pipe(z.string().min(min, `Write the ${what}.`).max(max, `Keep the ${what} under ${max} characters.`));

export const announcementSchema = z.object({
  title: text(2, 120, "title"),
  body: text(2, 2000, "message"),
  audience: z.enum(["school", "class"]),
  classId: z.string().uuid().nullable(),
}).refine((a) => (a.audience === "class") === !!a.classId, { message: "Choose the class.", path: ["classId"] });

export const newThreadSchema = z.object({
  studentId: z.string().uuid("Choose a child."),
  recipient: z.enum(["class_teacher", "office"]),
  subject: text(2, 120, "subject"),
  body: text(1, 2000, "message"),
});

export const replySchema = z.object({ threadId: z.string().uuid(), body: text(1, 2000, "message") });

export type ThreadState = { last_sender: "parent" | "staff"; last_message_at: string; parent_read_at: string | null; staff_read_at: string | null };
const after = (a: string, b: string | null) => !b || new Date(a).getTime() > new Date(b).getTime();
/** The school wrote last and the parent hasn't opened it since. */
export const unreadForParent = (t: ThreadState) => t.last_sender === "staff" && after(t.last_message_at, t.parent_read_at);
/** The parent wrote last and nobody at the school has opened it since. */
export const unreadForStaff = (t: ThreadState) => t.last_sender === "parent" && after(t.last_message_at, t.staff_read_at);

export type Announcement = { id: string; school_id: string; audience: "school" | "class"; class_id: string | null; title: string; body: string; posted_at: string };
/** The announcements a parent sees: their children's schools' school-wide ones, and their children's classes'. */
export function announcementsForKids<T extends Announcement>(list: T[], kids: { school_id: string; class_id: string | null }[]): T[] {
  const schools = new Set(kids.map((k) => k.school_id));
  const classes = new Set(kids.flatMap((k) => (k.class_id ? [k.class_id] : [])));
  return list.filter((a) => schools.has(a.school_id) && (a.audience === "school" || (a.class_id != null && classes.has(a.class_id))))
    .sort((a, b) => b.posted_at.localeCompare(a.posted_at));
}

export type DayRow = { date: string; status: "present" | "late" | "absent" | "excused" | "pending" };
export type Term = { name: string; starts_on: string; ends_on: string };
export type AttendanceGroup = { label: string; days: DayRow[]; present: number; late: number; absent: number; excused: number; schoolDays: number };

/** School days grouped by term when the school has terms, otherwise by month; newest first. Pending days are left out. */
export function groupAttendance(days: DayRow[], terms: Term[]): AttendanceGroup[] {
  const label = (d: string) => terms.find((t) => d >= t.starts_on && d <= t.ends_on)?.name
    ?? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { month: "long", year: "numeric", timeZone: "UTC" });
  const groups = new Map<string, DayRow[]>();
  for (const d of [...days].filter((x) => x.status !== "pending").sort((a, b) => b.date.localeCompare(a.date))) groups.set(label(d.date), [...(groups.get(label(d.date)) ?? []), d]);
  return [...groups].map(([l, ds]) => ({
    label: l, days: ds, schoolDays: ds.length,
    present: ds.filter((d) => d.status === "present").length, late: ds.filter((d) => d.status === "late").length,
    absent: ds.filter((d) => d.status === "absent").length, excused: ds.filter((d) => d.status === "excused").length,
  }));
}

/** A short receipt number from the payment's reference, the same on screen and on paper. */
export function receiptNo(reference: string): string {
  return reference.replace(/^TAPIN-FEE-/, "").replace(/[^A-Za-z0-9]/g, "").slice(-10).toUpperCase();
}

export const METHOD_LABEL: Record<string, string> = { opay: "Paid online (Flutterwave)", cash: "Cash at the office", bank: "Bank transfer", pos: "Card at the office (POS)" };

export const CHILD_TABS = ["today", "attendance", "learning", "results", "fees", "wallet", "pickup", "photos"] as const;
export type ChildTab = (typeof CHILD_TABS)[number];
export const isChildTab = (t: unknown): t is ChildTab => typeof t === "string" && (CHILD_TABS as readonly string[]).includes(t);
