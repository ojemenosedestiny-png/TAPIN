/**
 * The pastor's summary after the last service: pure helpers, unit tested. lib/church-alerts-server.ts does the work.
 * Counts only, never a child's name: it goes to a phone, and phones get passed around.
 */
import { dayLabel } from "@/lib/briefing";

export type ChurchNumbers = {
  day: string; children: number; families: number; last_week: number; first_timers: number; registered: number;
  calls: number; refused: number; waiting: number; workers?: number; services: { name: string; children: number }[];
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "84 children from 52 families, 6 more than last week." and then the rest, one sentence each. */
export function summaryParts(n: ChurchNumbers): { attendance: string; rest: string } {
  const gap = n.children - n.last_week;
  const than = !n.last_week ? "" : gap === 0 ? ", the same as last week" : `, ${Math.abs(gap)} ${gap > 0 ? "more" : "fewer"} than last week`;
  const held = n.services.filter((s) => s.children > 0);
  const each = held.length > 1 ? ` ${held.map((s) => `${s.name}: ${s.children}`).join(", ")}.` : "";
  return {
    attendance: `${count(n.children, "child", "children")} from ${count(n.families, "family", "families")}${than}.${each}`,
    rest: [
      n.first_timers ? `${count(n.first_timers, "family was a first-timer", "families were first-timers")}.` : null,
      n.registered ? `${count(n.registered, "new family", "new families")} registered.` : null,
      n.calls ? `Parents were called ${n.calls === 1 ? "once" : `${n.calls} times`}.` : null,
      n.refused ? `${count(n.refused, "pickup was", "pickups were")} refused.` : null,
      n.waiting ? `${count(n.waiting, "child was", "children were")} not marked as collected.` : "Every child was collected.",
    ].filter(Boolean).join(" "),
  };
}

/** The briefing template: {{1}} church, {{2}} day, {{3}} attendance, {{4}} the rest. No line breaks (Meta refuses them). */
export function summaryVars(church: string, n: ChurchNumbers): Record<string, string> {
  const p = summaryParts(n);
  return { "1": church, "2": dayLabel(n.day), "3": p.attendance, "4": p.rest };
}

/** The same as text (the SMS fallback and the message log). */
export function summaryText(church: string, n: ChurchNumbers): string {
  const p = summaryParts(n);
  return `${church}, ${dayLabel(n.day)}: ${p.attendance} ${p.rest}`;
}
