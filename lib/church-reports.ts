/** A church's reports: the shape of church_report in the database, and pure helpers, unit tested. */
export type ChurchParent = { name: string; phone: string };
export type FollowupParent = ChurchParent & { sent: string | null; status: string | null; reply: string | null; stopped: boolean };
export type ChurchReport = {
  today: string;
  weeks: { week: string; day: string | null; children: number }[];
  months: { month: string; families: number }[];
  services: { date: string; name: string; children: number; families: number; first_timers: number }[];
  rooms: { date: string; service: string; room: string | null; children: number }[];
  first_timers: { family_id: string; family: string; marked: boolean; first_day: string; last_day: string; days: number; parents: FollowupParent[] }[];
  care: { family_id: string; family: string; last_day: string; days: number; missed: number; parents: ChurchParent[] }[];
  served: { staff_id: string; name: string; day: string }[];
};

const nice = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { timeZone: "UTC", ...o });
export const shortDay = (d: string) => nice(d, { day: "numeric", month: "short" });
export const monthName = (d: string) => nice(d, { month: "short" });

/** The weeks worth drawing: not those before the church began, nor this one until a child has come. */
export function growthWeeks(r: Pick<ChurchReport, "weeks">) {
  const from = r.weeks.findIndex((w) => w.children > 0);
  if (from < 0) return [];
  const to = r.weeks.at(-1)!.children ? r.weeks.length : r.weeks.length - 1;
  return r.weeks.slice(from, to).map((w) => ({ day: w.day ?? w.week, children: w.children }));
}

/** "Sunday" when the fullest day of every week is a Sunday, "Saturday" the same way, otherwise "week". */
export function meetingDay(weeks: { day: string; children: number }[]): string {
  const days = new Set(weeks.filter((w) => w.children).map((w) => nice(w.day, { weekday: "long" })));
  return days.size === 1 ? [...days][0]! : "week";
}

/** The last four weeks against the four before: null until there are eight. */
export function growthChange(weeks: { children: number }[]): number | null {
  if (weeks.length < 8) return null;
  const mean = (w: { children: number }[]) => w.reduce((n, x) => n + x.children, 0) / w.length;
  const before = mean(weeks.slice(-8, -4));
  return before ? Math.round(((mean(weeks.slice(-4)) - before) / before) * 100) : null;
}

export const cameBack = (f: { days: number }) => f.days >= 2;

/** Each worker once: how many of the service days they served, and the last one. Those who served most come first. */
export function workerRota(served: ChurchReport["served"]) {
  const by = new Map<string, { id: string; name: string; days: string[] }>();
  for (const s of served) {
    const w = by.get(s.staff_id) ?? { id: s.staff_id, name: s.name, days: [] };
    w.days.push(s.day);
    by.set(s.staff_id, w);
  }
  return [...by.values()].map((w) => ({ ...w, days: w.days.sort() })).sort((a, b) => b.days.length - a.days.length || a.name.localeCompare(b.name));
}

/** Where one family's follow-up stands, from its parents' messages. */
export type FollowupState = "none" | "waiting" | "sent" | "failed" | "replied" | "stopped";
export function followupState(parents: FollowupParent[]): FollowupState {
  const got = parents.filter((p) => p.sent);
  if (!got.length) return "none";
  if (got.some((p) => p.reply)) return "replied";
  if (got.every((p) => p.stopped)) return "stopped";
  // No message row: it went, and has since been cleared from the message log.
  if (got.some((p) => p.status === "sent" || p.status === null)) return "sent";
  return got.some((p) => p.status === "queued" || p.status === "sending") ? "waiting" : "failed";
}
export const FOLLOWUP_LABEL: Record<FollowupState, string> = { none: "Not sent", waiting: "Sending", sent: "Sent", failed: "Not delivered", replied: "Replied", stopped: "Asked to stop" };

/** The whole message as a parent reads it. The church writes only the middle. */
export const followupText = (church: string, words: string) => `Thank you for worshipping with ${church}. ${words} Reply STOP to turn these off.`;
/** WhatsApp refuses line breaks and long gaps inside a template's blanks. */
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export type HallView = { church: string; live: boolean; codes: { code: string; left: number }[] };
