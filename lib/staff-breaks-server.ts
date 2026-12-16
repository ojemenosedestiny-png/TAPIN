/** Office stepping out (server only): the tap at the kiosk, the choice after it, and who is out right now. */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { KioskDevice } from "@/lib/kiosk-auth";
import type { TapResponse } from "@/app/api/tap/route";
import { decideStaffTap } from "@/lib/lessons";
import { friendlyTime, hhmm, localDate, localTime } from "@/lib/time";
import { BREAK_DEFAULTS, BREAK_LABEL, awayNote, breakLimit, breakOptions, timeAway, type BreakReason, type BreakSettings } from "@/lib/staff-breaks";

type Db = ReturnType<typeof createAdminClient>;

export async function breakSettings(db: SupabaseClient, schoolId: string): Promise<BreakSettings> {
  const { data } = await db.from("staff_break_settings").select("lunch_minutes, meeting_minutes, errand_minutes, other_minutes, note_after_minutes").eq("school_id", schoolId).maybeSingle();
  return (data as BreakSettings | null) ?? BREAK_DEFAULTS;
}

type OpenBreak = { id: string; reason: BreakReason; out_at: string; limit_minutes: number };
async function openBreak(db: Db, staffId: string, date: string): Promise<OpenBreak | null> {
  const { data } = await db.from("staff_breaks").select("id, reason, out_at, limit_minutes").eq("staff_id", staffId).eq("date", date)
    .is("in_at", null).eq("never_returned", false).maybeSingle();
  return data as OpenBreak | null;
}

/** Back in the office. False when there was nothing to end (or another kiosk got there first). */
async function endBreak(db: Db, b: OpenBreak, at: Date): Promise<boolean> {
  if (at < new Date(b.out_at)) return false; // an older tap, sent late
  const { data, error } = await db.from("staff_breaks").update({ in_at: at.toISOString() }).eq("id", b.id).is("in_at", null).eq("never_returned", false).select("id");
  if (error) console.error("staff break end", error.code);
  return !!data?.length;
}

/** Tapping at the assembly point during a roll call: they are back. */
export async function backDuringEmergency(db: Db, device: KioskDevice, staffId: string, at: Date): Promise<void> {
  const b = await openBreak(db, staffId, localDate(at, device.school.timezone));
  if (b) await endBreak(db, b, at);
}

/**
 * A staff tap at an office. Out → welcome back. In → Going home or Stepping out. Null for a plain attendance tap
 * (arrival, already gone home, or a tap an offline kiosk sent later), which the normal rules handle.
 * Someone already out is always welcomed back, even if stepping out was switched off meanwhile.
 */
export async function staffBreakTap(db: Db, device: KioskDevice, o: {
  staffId: string; tappedAt: Date; enabled: boolean; today: { sign_in_at: string | null; sign_out_at: string | null } | null;
  log: (result: "duplicate" | "menu" | "staff_back") => Promise<number | null>;
}): Promise<Omit<TapResponse, "time"> | null> {
  const school = device.school;
  const [open, { data: last }, settings] = await Promise.all([
    openBreak(db, o.staffId, localDate(o.tappedAt, school.timezone)),
    db.from("tap_events").select("tapped_at").eq("holder_type", "staff").eq("holder_id", o.staffId)
      .in("result", ["signed_in", "signed_out", "duplicate", "menu", "staff_back"]).order("tapped_at", { ascending: false }).limit(1).maybeSingle(),
    breakSettings(db, school.id),
  ]);
  if (!open && !o.enabled) return null;

  const decision = decideStaffTap({
    tappedAt: o.tappedAt, now: new Date(), lastTapAt: last ? new Date(last.tapped_at) : null,
    hasOpenLesson: false, signedIn: !!o.today?.sign_in_at, signedOut: !!o.today?.sign_out_at,
  });
  const ignored = async () => { await o.log("duplicate"); return { action: "duplicate" as const, reason: "recent_tap" }; };
  if (decision.kind === "duplicate") return ignored();
  if (open) {
    if (!(await endBreak(db, open, o.tappedAt))) return ignored();
    await o.log("staff_back");
    return { action: "staff_back", break_label: BREAK_LABEL[open.reason], allowed: open.limit_minutes, ...timeAway(new Date(open.out_at), o.tappedAt, open.limit_minutes) };
  }
  if (decision.kind !== "menu") return null;
  const tapId = await o.log("menu");
  if (!tapId) return { action: "duplicate", reason: "recent_tap" };
  return { action: "break_menu", tap_id: tapId, breaks: breakOptions(settings) };
}

type Choice = { ok: true; response: Omit<TapResponse, "time">; early?: boolean } | { ok: false; status: number; error: string };
const SIGNED_OUT: Choice = { ok: false, status: 409, error: "You have already checked out today." };

export async function stepOut(db: Db, device: KioskDevice, o: { staffId: string; tapId: number; reason: BreakReason; now: Date }): Promise<Choice> {
  const school = device.school;
  const date = localDate(o.now, school.timezone);
  const [{ data: today }, settings] = await Promise.all([
    db.from("attendance").select("sign_in_at, sign_out_at").eq("school_id", school.id).eq("holder_type", "staff").eq("holder_id", o.staffId).eq("date", date).maybeSingle(),
    breakSettings(db, school.id),
  ]);
  if (!today?.sign_in_at) return { ok: false, status: 409, error: "Please tap your card again." };
  if (today.sign_out_at) return SIGNED_OUT;
  const answer = (reason: BreakReason, outAt: Date, limit: number): Choice => ({
    ok: true, response: { action: "stepped_out", break_label: BREAK_LABEL[reason], allowed: limit, back_by: friendlyTime(new Date(outAt.getTime() + limit * 60_000), school.timezone) },
  });
  const limit = breakLimit(settings, o.reason);
  const { error } = await db.from("staff_breaks").insert({
    school_id: school.id, staff_id: o.staffId, date, reason: o.reason, out_at: o.now.toISOString(), limit_minutes: limit, out_tap_id: o.tapId,
  });
  if (!error) return answer(o.reason, o.now, limit);
  if (error.code === "23505") {
    // The same choice sent twice: answer the same way again.
    const { data: same } = await db.from("staff_breaks").select("reason, out_at, limit_minutes").eq("out_tap_id", o.tapId).maybeSingle();
    if (same) return answer(same.reason as BreakReason, new Date(same.out_at), same.limit_minutes);
    return { ok: false, status: 409, error: "You are already out. Tap your card again to come back in." };
  }
  console.error("staff break", error.code);
  return { ok: false, status: 500, error: "That didn't work. Please try again." };
}

export async function goHome(db: Db, device: KioskDevice, o: { staffId: string; tapId: number; now: Date }): Promise<Choice> {
  const school = device.school;
  const { data: used } = await db.from("staff_breaks").select("id").eq("out_tap_id", o.tapId).maybeSingle();
  if (used) return { ok: false, status: 409, error: "You stepped out on that tap. Please tap your card again." };
  const early = localTime(o.now, school.timezone) < hhmm(school.closing_time);
  const date = localDate(o.now, school.timezone);
  const { data: done, error } = await db.from("attendance").update({ sign_out_at: o.now.toISOString(), early_release: early })
    .eq("school_id", school.id).eq("holder_type", "staff").eq("holder_id", o.staffId).eq("date", date).not("sign_in_at", "is", null).is("sign_out_at", null).select("sign_in_at").maybeSingle();
  if (error) {
    console.error("staff going home", error.code);
    return { ok: false, status: 500, error: "That didn't work. Please try again." };
  }
  if (!done) return SIGNED_OUT;
  return { ok: true, early, response: { action: "signed_out", in_since: done.sign_in_at as string } };
}

/** Who is out of the office right now: staff id → the break. Works with the admin client or a school admin's own. */
export async function staffOutNow(db: SupabaseClient, schoolId: string, date: string): Promise<Map<string, { reason: BreakReason; out_at: string; limit_minutes: number }>> {
  const { data } = await db.from("staff_breaks").select("staff_id, reason, out_at, limit_minutes").eq("school_id", schoolId).eq("date", date).is("in_at", null).eq("never_returned", false);
  return new Map((data ?? []).map((b) => [b.staff_id as string, { reason: b.reason as BreakReason, out_at: b.out_at as string, limit_minutes: b.limit_minutes as number }]));
}

/** Staff id → "Lunch since 1:02 PM", for the roll call. */
export async function awayNotes(db: SupabaseClient, schoolId: string, date: string, timeZone: string): Promise<Map<string, string>> {
  return new Map([...(await staffOutNow(db, schoolId, date))].map(([id, b]) => [id, awayNote(b.reason, friendlyTime(b.out_at, timeZone))]));
}
