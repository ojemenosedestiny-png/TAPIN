/**
 * The lesson loop's rules (no database, no server): which timetable slot a tap belongs to, short lessons, weeks, and
 * what a board shows. run_lesson_loop() in supabase/migrations/20270118000001_lesson_loop.sql uses the same numbers.
 */
import type { Coverage } from "@/lib/scheme";

/** A teacher may tap in this many minutes before their period starts. */
export const EARLY_TAP_MIN = 10;
/** No tap-in this long after a period starts: a missed lesson. */
export const MISSED_AFTER_MIN = 15;
/** A lesson shorter than this share of its period is "short". */
export const SHORT_SHARE = 0.6;

export const DAYS = [
  { day: 1, name: "Monday", short: "Mon" }, { day: 2, name: "Tuesday", short: "Tue" }, { day: 3, name: "Wednesday", short: "Wed" },
  { day: 4, name: "Thursday", short: "Thu" }, { day: 5, name: "Friday", short: "Fri" }, { day: 6, name: "Saturday", short: "Sat" },
  { day: 7, name: "Sunday", short: "Sun" },
] as const;

export type Slot = {
  slot_id: string; class_id: string; subject_id: string | null; staff_id: string | null; classroom_id: string | null;
  period_id: string; period_name: string; starts_at: string; ends_at: string; week_start: string;
};

const DAY_MS = 86_400_000;
const parseDay = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
const isoOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** 1 Monday … 7 Sunday, for a YYYY-MM-DD date. */
export function isoDay(date: string): number {
  return ((new Date(parseDay(date)).getUTCDay() + 6) % 7) + 1;
}
/** The Monday of a date's week. */
export function mondayOf(date: string): string {
  return isoOf(parseDay(date) - (isoDay(date) - 1) * DAY_MS);
}
export function addDays(date: string, n: number): string {
  return isoOf(parseDay(date) + n * DAY_MS);
}

/** "08:40:00" or "08:40" → minutes after midnight. */
export function minutesOf(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}
export function periodMinutes(startsAt: string, endsAt: string): number {
  return minutesOf(endsAt) - minutesOf(startsAt);
}

/** Whether a tap at this local time ("HH:MM") is for this period: from 10 minutes before it starts until it ends. */
export function inSlotWindow(slot: Pick<Slot, "starts_at" | "ends_at">, localTime: string): boolean {
  const t = minutesOf(localTime);
  return t >= minutesOf(slot.starts_at) - EARLY_TAP_MIN && t < minutesOf(slot.ends_at);
}

/** A lesson under 60% of its period. */
export function isShort(minutes: number, periodLength: number | null | undefined): boolean {
  return !!periodLength && periodLength > 0 && minutes < Math.ceil(periodLength * SHORT_SHARE);
}

/**
 * The teacher's slot for a tap at a reader: theirs, with a subject, in its tap window, and in this room. A class's own
 * reader takes its class's slots; a reader placed in a classroom takes that room's slots (or its home class's slots
 * with no room set); a shared-room reader with no classroom takes any of the teacher's slots.
 */
export function slotForTap(
  slots: Slot[], o: { staffId: string; localTime: string; classId: string | null; classroomId: string | null; homeClassId: string | null },
): Slot | null {
  const mine = slots.filter((s) => s.staff_id === o.staffId && s.subject_id && inSlotWindow(s, o.localTime));
  const here = mine.filter((s) => {
    if (o.classId) return s.class_id === o.classId;
    if (o.classroomId) return s.classroom_id === o.classroomId || (!s.classroom_id && !!o.homeClassId && s.class_id === o.homeClassId);
    return true;
  });
  return here.sort((a, b) => minutesOf(a.starts_at) - minutesOf(b.starts_at))[0] ?? null;
}

/** The slots that happen in a classroom: set to that room, or the home class's slots with no room set. */
export function slotsInRoom(slots: Slot[], classroomId: string, homeClassId: string | null): Slot[] {
  return slots
    .filter((s) => s.subject_id && (s.classroom_id === classroomId || (!s.classroom_id && !!homeClassId && s.class_id === homeClassId)))
    .sort((a, b) => minutesOf(a.starts_at) - minutesOf(b.starts_at));
}

/** The next slot in a room after a local time, or null. */
export function nextSlot(slots: Slot[], localTime: string): Slot | null {
  const t = minutesOf(localTime);
  return slots.find((s) => minutesOf(s.starts_at) > t) ?? null;
}

export const COVERAGE: { value: Coverage; label: string }[] = [
  { value: "full", label: "Covered fully" },
  { value: "partial", label: "Partly covered" },
  { value: "none", label: "Not covered" },
];
export function isCoverage(v: unknown): v is Coverage {
  return v === "full" || v === "partial" || v === "none";
}

// ------------------------------------------------------------------ what a board shows

export type BoardResource = { id: string; kind: "file" | "link"; title: string; href: string | null; mime: string | null };
export type BoardLesson = {
  id: string; subject: string; teacher: string; className: string; startedAt: string; plannedEnd: string | null; unscheduled: boolean;
  weekNo: number | null; carried: boolean; topic: string | null; objectives: string[]; slides: { title: string; body: string }[];
  resources: BoardResource[]; draft: boolean;
};
export type BoardState = { slide: number; resourceId: string | null; blank: boolean };
export type BoardSlotView = { period: string; startsAt: string; endsAt: string; subject: string; className: string; teacher: string | null; topic: string | null; objectives: string[]; slides: { title: string; body: string }[] };
export type BoardPayload = {
  school: { name: string; logo_url: string | null };
  classroom: { id: string; name: string; className: string | null };
  now: string;
  timezone: string;
  lesson: BoardLesson | null;
  state: BoardState;
  next: { period: string; startsAt: string; subject: string; teacher: string | null } | null;
  /** Today's lessons in this room, kept on the board in case the network drops. */
  today: BoardSlotView[];
  /** Teachers timetabled in this room now, who may start their lesson here with their staff PIN. */
  teachersNow: { id: string; name: string }[];
  channel: string;
};

/** Which slide to show: kept inside the lesson's slides. */
export function clampSlide(slide: number, count: number): number {
  return count <= 0 ? 0 : Math.min(Math.max(0, Math.trunc(slide)), count - 1);
}

/** The instant a school's local date and time ("YYYY-MM-DD", "HH:MM[:SS]") happens. */
export function zonedInstant(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi, s] = time.split(":").map(Number);
  const guess = Date.UTC(y!, mo! - 1, d!, h ?? 0, mi ?? 0, s ?? 0);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asLocal = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return new Date(guess - (asLocal - guess));
}
