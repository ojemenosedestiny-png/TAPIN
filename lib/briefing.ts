/**
 * The proprietor's morning briefing: pure helpers, unit tested. lib/briefing-server.ts does the work.
 * Counts only, never a child's name: it goes to a phone, and phones get passed around.
 */
import { formatKobo } from "@/lib/money";

export type BriefingNumbers = {
  today: string; since: string;
  attendance: { students: number; in: number; late: number; excused: number; staff: number; staff_in: number; staff_late: number };
  issues: { missing: number; missing_open: number; kinds: Record<string, number> };
  money: { fees_online: number; fees_office: number; fees_owing: number; sales: number; sales_count: number; topups: number };
  waiting: { notes: number; payouts: number; calls: number };
};

/** Which parts the school has. */
export type BriefingParts = { missing: boolean; fees: boolean; wallet: boolean; notes: boolean; chase: boolean };

export type BriefingSettings = { enabled: boolean; sendTime: string; weekends: boolean; extraPhones: string[] };
export const DEFAULT_BRIEFING: BriefingSettings = { enabled: true, sendTime: "08:30", weekends: false, extraPhones: [] };
/** After this long past the send time, a missed briefing isn't sent late (the day has moved on). */
export const BRIEFING_WINDOW_MINUTES = 120;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Monday 15 December" */
export function dayLabel(isoDate: string): string {
  return new Date(`${isoDate}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}
/** "since yesterday" or "since Friday". */
export function sinceLabel(since: string, today: string): string {
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 86_400_000);
  return days === 1 ? "yesterday" : new Date(`${since}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
}

/** Whether it's time to send: a day it goes out, at or after the send time, within the window, not yet sent today. */
export function briefingDue(o: { localDate: string; localTime: string; weekday: number; schoolDay: boolean; lastSentOn: string | null; settings: BriefingSettings }): boolean {
  const s = o.settings;
  if (!s.enabled || o.lastSentOn === o.localDate) return false;
  const weekend = o.weekday === 0 || o.weekday === 6;
  if (weekend ? !s.weekends : !o.schoolDay) return false;
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const late = mins(o.localTime) - mins(s.sendTime);
  return late >= 0 && late <= BRIEFING_WINDOW_MINUTES;
}

const ISSUE_LABEL: Record<string, [string, string]> = {
  unknown_card: ["unknown card tapped", "unknown cards tapped"],
  no_card: ["child came without a card", "children came without a card"],
  device_offline: ["reader went offline", "readers went offline"],
  pickup_denied: ["pickup refused (not on the list)", "pickups refused (not on the list)"],
  handover_flag: ["handover flagged", "handovers flagged"],
  early_pickup: ["early pickup request", "early pickup requests"],
  emergency: ["emergency roll call", "emergency roll calls"],
  sms_failed: ["message failed to send", "messages failed to send"],
};

/** The briefing's lines, by section. Sections with nothing to say are left out (except attendance). */
export function briefingSections(n: BriefingNumbers, parts: BriefingParts, teaching: string | null = null): { attendance: string; rest: string[] } {
  const a = n.attendance;
  const notIn = Math.max(a.students - a.in - a.excused, 0);
  const att = [
    `${a.in} of ${a.students} children in`,
    a.late ? `${a.late} late` : null,
    a.excused ? `${a.excused} reported absent` : null,
    notIn ? `${notIn} not in yet` : null,
  ].filter(Boolean).join(", ");
  const staff = a.staff ? `; staff ${a.staff_in} of ${a.staff} in${a.staff_late ? `, ${a.staff_late} late` : ""}` : "";

  const since = sinceLabel(n.since, n.today);
  const rest: string[] = [];
  const issues: string[] = [];
  if (parts.missing && n.issues.missing) {
    issues.push(`${plural(n.issues.missing, "missing-child alert")}${n.issues.missing_open ? ` (${n.issues.missing_open} never cleared)` : ", all cleared"}`);
  }
  for (const [kind, [one, many]] of Object.entries(ISSUE_LABEL)) {
    const c = n.issues.kinds[kind] ?? 0;
    if (c) issues.push(`${c} ${c === 1 ? one : many}`);
  }
  rest.push(issues.length ? `Since ${since}: ${issues.join(", ")}.` : `Since ${since}: no alerts.`);
  if (teaching) rest.push(teaching);

  const money: string[] = [];
  if (parts.fees) {
    const paid = n.money.fees_online + n.money.fees_office;
    money.push(`fees received ${formatKobo(paid)}${paid ? ` (${formatKobo(n.money.fees_online)} online)` : ""}, ${formatKobo(n.money.fees_owing)} still owing`);
  }
  if (parts.wallet) {
    money.push(`tuck shop ${formatKobo(n.money.sales)} from ${plural(n.money.sales_count, "sale")}, top-ups ${formatKobo(n.money.topups)}`);
  }
  if (money.length) rest.push(`Money since ${since}: ${money.join("; ")}.`);

  const waiting: string[] = [];
  if (parts.notes && n.waiting.notes) waiting.push(`${plural(n.waiting.notes, "teacher note")} to approve`);
  if (parts.wallet && n.waiting.payouts) waiting.push(`${plural(n.waiting.payouts, "payout")} to approve`);
  if (parts.chase && n.waiting.calls) waiting.push(`${plural(n.waiting.calls, "absent child", "absent children")} whose parents didn't reply`);
  if (waiting.length) rest.push(`Waiting for you: ${waiting.join(", ")}.`);

  return { attendance: `${att}${staff}.`, rest };
}

/** The WhatsApp template: {{1}} school, {{2}} day, {{3}} attendance, {{4}} the rest. No line breaks (Meta refuses them). */
export function briefingVars(school: string, n: BriefingNumbers, parts: BriefingParts, teaching: string | null = null): Record<string, string> {
  const s = briefingSections(n, parts, teaching);
  return { "1": school, "2": dayLabel(n.today), "3": s.attendance, "4": s.rest.join(" ") };
}

/** The same briefing as text (the SMS fallback and the message log). */
export function briefingText(school: string, n: BriefingNumbers, parts: BriefingParts, teaching: string | null = null): string {
  const s = briefingSections(n, parts, teaching);
  return [`Good morning. ${school}, ${dayLabel(n.today)}:`, s.attendance, ...s.rest].join("\n");
}
