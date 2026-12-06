/**
 * A student who came without their card: signed in or out by staff instead (at the kiosk, confirmed with a staff
 * card, or on the dashboard). The tap is recorded with NO_CARD_UID in place of a card number.
 * Server only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NO_CARD_UID } from "@/lib/nfc";
import { localDate } from "@/lib/time";

/** Forgetting on this many school days in 30 earns the office a "check or replace the card" note. */
export const NO_CARD_REPEAT_DAYS = 3;

/** The office hears about each no-card sign-in or sign-out, and once a month about a child who keeps forgetting. */
export async function noCardNotes(db: SupabaseClient, o: {
  schoolId: string; studentId: string; name: string; place: string; time: string; by: string;
  action: "signed_in" | "signed_out"; at: Date; timeZone: string;
}) {
  const day = localDate(o.at, o.timeZone);
  const inOut = o.action === "signed_in" ? "signed in" : "signed out";
  const { error } = await db.from("notifications").insert({
    school_id: o.schoolId, kind: "no_card", message: `${o.name} ${inOut} without a card at ${o.place}, ${o.time}. By ${o.by}.`,
    dedupe_key: `nocard:${o.studentId}:${day}:${o.action}`,
  });
  if (error && error.code !== "23505") console.error("no card note", error);

  const since = new Date(o.at.getTime() - 30 * 86_400_000).toISOString();
  const { data: taps } = await db.from("tap_events").select("tapped_at")
    .eq("school_id", o.schoolId).eq("holder_id", o.studentId).eq("uid", NO_CARD_UID).gte("tapped_at", since).limit(100);
  const days = new Set((taps ?? []).map((t) => localDate(t.tapped_at as string, o.timeZone)));
  if (days.size < NO_CARD_REPEAT_DAYS) return;
  const { error: e2 } = await db.from("notifications").insert({
    school_id: o.schoolId, kind: "no_card",
    message: `${o.name} has come without a card on ${days.size} days in the last 30. Check the card still works, or give a replacement (block the old one).`,
    dedupe_key: `nocard-repeat:${o.studentId}:${day.slice(0, 7)}`,
  });
  if (e2 && e2.code !== "23505") console.error("no card repeat note", e2);
}
