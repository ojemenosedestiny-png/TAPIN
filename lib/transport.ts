/**
 * Transport (School OS step 8, part E): pure rules, unit tested. lib/transport-server.ts does the work.
 *
 *   Morning trip ("to school"): children tap on at their stop and off at school. Parents may get "got on the bus".
 *   Afternoon trip ("going home"): children tap on at school (they leave school: the gate's "left school on the bus"
 *   message, sent once even if they tapped out at the gate too) and off at their stop ("got off at their stop").
 *   Ending a trip with a child still tapped on raises the alarm at once.
 */
import { z } from "zod";

export type Direction = "to_school" | "home";
export const DIRECTIONS: readonly Direction[] = ["to_school", "home"];
export const DIRECTION_LABEL: Record<Direction, string> = { to_school: "Morning: to school", home: "Afternoon: going home" };
export const DIRECTION_SHORT: Record<Direction, string> = { to_school: "To school", home: "Going home" };

/** The trip a reader suggests: mornings go to school, afternoons go home. */
export function suggestedDirection(localHour: number): Direction {
  return localHour < 12 ? "to_school" : "home";
}

/** A second tap by the same child within this time is the same tap (a card held to the reader). */
export const SAME_TAP_MS = 60_000;
/** Taps synced later than this are recorded but parents aren't messaged (the news is out of date). */
export const STALE_MESSAGE_MS = 2 * 60 * 60_000;
/** Offline taps older than this aren't accepted at all. */
export const MAX_OFFLINE_MS = 18 * 60 * 60_000;

export type TapKind = "on" | "off";

/** On or off: the opposite of the child's last tap on this trip (or "same" within a minute of it). */
export function nextTap(last: { kind: TapKind; at: string } | null, at: Date): TapKind | "same" {
  if (!last) return "on";
  if (Math.abs(at.getTime() - new Date(last.at).getTime()) < SAME_TAP_MS) return "same";
  return last.kind === "on" ? "off" : "on";
}

/** Whether parents still hear about a tap that reached TapIn late. */
export function worthTelling(tappedAt: Date, now: Date): boolean {
  return now.getTime() - tappedAt.getTime() <= STALE_MESSAGE_MS;
}

/** Children whose last tap on a trip is "on". Taps in any order. */
export function stillOn(taps: { student_id: string; kind: TapKind; tapped_at: string }[]): string[] {
  const last = new Map<string, { kind: TapKind; at: number }>();
  for (const t of taps) {
    const at = new Date(t.tapped_at).getTime();
    const cur = last.get(t.student_id);
    if (!cur || at >= cur.at) last.set(t.student_id, { kind: t.kind, at });
  }
  return [...last].filter(([, v]) => v.kind === "on").map(([k]) => k);
}

/** The message a tap sends, or null. */
export function messageFor(direction: Direction, kind: TapKind, s: { board_alert: boolean; left_alert: boolean; home_alert: boolean }): "bus" | "bus_home" | "bus_board" | null {
  if (direction === "home") return kind === "on" ? (s.left_alert ? "bus" : null) : s.home_alert ? "bus_home" : null;
  return kind === "on" && s.board_alert ? "bus_board" : null;
}

// ------------------------------------------------------------------ words (each starts with the school's name)

export function busHomeMessage(o: { school: string; child: string; bus: string; time: string; stop: string | null }): string {
  return `${o.school}: ${o.child} got off ${o.bus} at ${o.time}${o.stop ? ` (their stop: ${o.stop})` : ""}.`;
}

export function busBoardMessage(o: { school: string; child: string; bus: string; time: string }): string {
  return `${o.school}: ${o.child} got on ${o.bus} at ${o.time} and is on the way to school.`;
}

/** To the Director: a trip ended with children still tapped on. */
export function stillOnMessage(o: { school: string; bus: string; time: string; names: string[] }): string {
  const n = o.names.length;
  const who = o.names.slice(0, 5).join(", ") + (n > 5 ? ` and ${n - 5} more` : "");
  return `${o.school}: ${o.bus} ended its trip at ${o.time} with ${n} ${n === 1 ? "child" : "children"} still tapped on: ${who}. Please check the bus now.`;
}

/** "Ada O." */
export function shortName(first: string, last: string | null | undefined): string {
  const i = (last ?? "").trim().slice(0, 1).toUpperCase();
  return i ? `${first} ${i}.` : first;
}

// ------------------------------------------------------------------ forms

const name = (max: number) => z.string().trim().min(1, "Enter a name.").max(max, `Keep it under ${max} characters.`);
const optionalId = z.preprocess((v) => (v === "" || v == null ? null : v), z.uuid().nullable());
const optionalTime = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 07:15.").nullable());

export const busSchema = z.object({
  name: name(40),
  plate: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().min(2, "Enter the plate number.").max(20).nullable()),
  seats: z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().int("Seats must be a whole number.").min(1, "At least 1 seat.").max(120, "At most 120 seats.").nullable()),
  driver_staff_id: optionalId,
  escort_staff_id: optionalId,
});

export const routeSchema = z.object({ name: name(60), bus_id: optionalId });

export const stopSchema = z.object({ name: name(60), morning_time: optionalTime, afternoon_time: optionalTime });

export const settingsSchema = z.object({ board_alert: z.boolean(), left_alert: z.boolean(), home_alert: z.boolean() });

/** "07:15:00" → "7:15 AM". */
export function clockTime(t: string | null | undefined): string | null {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return `${((h! + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h! < 12 ? "AM" : "PM"}`;
}
