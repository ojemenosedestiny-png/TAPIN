/**
 * Office stepping out (staff_breaks). Pure rules and words, unit tested.
 * The every-minute job and the report's totals are in the database (check_staff_breaks, staff_break_summary).
 */
import { formatMinutes, minutesBetween } from "@/lib/lessons";

export const BREAK_REASONS = ["lunch", "meeting", "errand", "other"] as const;
export type BreakReason = (typeof BREAK_REASONS)[number];
export const BREAK_LABEL: Record<BreakReason, string> = { lunch: "Lunch", meeting: "Meeting", errand: "Errand", other: "Other" };

export type BreakSettings = { lunch_minutes: number; meeting_minutes: number; errand_minutes: number; other_minutes: number; note_after_minutes: number };
/** Matches the column defaults of staff_break_settings. */
export const BREAK_DEFAULTS: BreakSettings = { lunch_minutes: 60, meeting_minutes: 120, errand_minutes: 45, other_minutes: 30, note_after_minutes: 15 };

export type BreakOption = { reason: BreakReason; label: string; minutes: number };

export function breakLimit(s: BreakSettings, reason: BreakReason): number {
  return s[`${reason}_minutes`];
}

/** The kiosk's buttons, in order. */
export function breakOptions(s: BreakSettings): BreakOption[] {
  return BREAK_REASONS.map((reason) => ({ reason, label: BREAK_LABEL[reason], minutes: breakLimit(s, reason) }));
}

/** Time away in whole minutes, and how many of them were past the limit. */
export function timeAway(outAt: Date, inAt: Date, limit: number): { minutes: number; over: number } {
  const minutes = minutesBetween(outAt, inAt);
  return { minutes, over: Math.max(0, minutes - limit) };
}

/** "Lunch since 1:02 PM": the roll call and the Today page. */
export function awayNote(reason: string, since: string): string {
  return `${BREAK_LABEL[reason as BreakReason] ?? "Out"} since ${since}`;
}

export function backAfter(minutes: number): string {
  return minutes < 1 ? "Less than a minute" : formatMinutes(minutes);
}
