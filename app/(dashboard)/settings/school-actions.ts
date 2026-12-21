"use server";

import { isAdminRole } from "@/lib/auth/roles";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { schoolHas } from "@/lib/plans";
import { fieldErrors, holidaySchema, retentionSchema, schoolDaySchema } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";
import { normaliseNgPhone } from "@/lib/phone";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { processOutbox } from "@/lib/alerts";
import { lastServiceDay, queueSummary } from "@/lib/church-alerts-server";
import { queueBriefing } from "@/lib/briefing-server";

export async function saveSchoolDay(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const parsed = schoolDaySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const supabase = await createClient();
  const { error } = await supabase.from("schools").update(parsed.data).eq("id", user.schoolId);
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "school.update", entity: "schools", entityId: user.schoolId, details: parsed.data });
  revalidatePath("/settings");
  return { ok: "School day saved." };
}

/** Marks one day or a range (e.g. mid-term break) as holidays: no absence alerts, not counted absent. */
export async function addHolidays(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const parsed = holidaySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { from, to, note } = parsed.data;

  const rows: { school_id: string; date: string; is_holiday: boolean; note: string | null }[] = [];
  for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue; // weekends are never school days anyway
    rows.push({ school_id: user.schoolId, date: d.toISOString().slice(0, 10), is_holiday: true, note });
  }
  if (!rows.length) return { errors: { from: "Those dates are all weekend days." } };

  const supabase = await createClient();
  const { error } = await supabase.from("school_calendar").upsert(rows, { onConflict: "school_id,date" });
  if (error) return { errors: { _form: "Could not save the dates." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "calendar.add", entity: "school_calendar", details: { from, to, note, days: rows.length } });
  revalidatePath("/settings");
  return { ok: `${rows.length} school day${rows.length === 1 ? "" : "s"} marked as holiday.` };
}

export async function removeHoliday(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const date = String(formData.get("date") ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { errors: { _form: "Invalid date." } };
  const supabase = await createClient();
  const { error } = await supabase.from("school_calendar").delete().eq("school_id", user.schoolId).eq("date", date);
  if (error) return { errors: { _form: "Could not remove the date." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "calendar.remove", entity: "school_calendar", details: { date } });
  revalidatePath("/settings");
  return { ok: "Holiday removed." };
}

/** How long a leaver's records are kept before automatic deletion (NDPA 2023). */
export async function saveRetention(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const parsed = retentionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const supabase = await createClient();
  const { error } = await supabase.from("schools").update(parsed.data).eq("id", user.schoolId);
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "retention.update", entity: "schools", entityId: user.schoolId, details: parsed.data });
  revalidatePath("/settings");
  return { ok: `Leavers' records will be deleted ${parsed.data.retention_months} months after they leave.` };
}

/** Saves the school logo's storage path (uploaded by the browser into the school's own folder). */
export async function setSchoolLogo(path: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requireSchoolArea("settings");
  // Only a PNG in this school's own folder, e.g. "<school id>/logo-1731412345678.png".
  if (typeof path !== "string" || !path.startsWith(`${user.schoolId}/`) || !/^logo-\d{10,16}\.png$/.test(path.slice(user.schoolId.length + 1))) {
    return { ok: false, error: "Invalid logo location." };
  }
  const supabase = await createClient();
  const { data: before } = await supabase.from("schools").select("logo_url").eq("id", user.schoolId).single();
  const { error } = await supabase.from("schools").update({ logo_url: path }).eq("id", user.schoolId);
  if (error) return { ok: false, error: "Could not save the logo." };
  if (before?.logo_url && before.logo_url !== path && before.logo_url.startsWith(`${user.schoolId}/`)) {
    await supabase.storage.from("photos").remove([before.logo_url]);
  }
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "school.logo", entity: "schools", entityId: user.schoolId });
  revalidatePath("/settings");
  return { ok: true };
}

const handoverSchema = z.object({
  handover_enabled: z.boolean(),
  late_pickup_minutes: z.coerce.number().int("Whole minutes, please.").min(0, "0 to 240 minutes.").max(240, "0 to 240 minutes."),
});

/** Parent handover at the gate (drop-off and pickup taps) and the late-pickup alert. */
export async function saveHandover(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const parsed = handoverSchema.safeParse({ handover_enabled: formData.get("handover_enabled") === "on", late_pickup_minutes: formData.get("late_pickup_minutes") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const supabase = await createClient();
  const { error } = await supabase.from("schools").update(parsed.data).eq("id", user.schoolId);
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "school.update", entity: "schools", entityId: user.schoolId, details: parsed.data });
  revalidatePath("/settings");
  return { ok: parsed.data.handover_enabled ? "Parent handover is on at the gate." : "Parent handover is off: children tap in and out on their own." };
}

/** The church's check-in desk: whether parents get a printed tag that matches the wristband. */
export async function saveChurchDesk(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "wristband_print"))) return { errors: { _form: "Wristband printing isn't switched on." } };
  const parent_tag = formData.get("parent_tag") === "on";
  const { error } = await db.from("church_desk_settings").upsert({ school_id: user.schoolId, parent_tag, updated_by: user.id, updated_at: new Date().toISOString() });
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "church.desk", entity: "church_desk_settings", entityId: user.schoolId, details: { parent_tag } });
  revalidatePath("/settings");
  return { ok: parent_tag ? "A parent tag prints with the wristbands. Tablets pick this up within 3 minutes." : "Only wristbands print. Tablets pick this up within 3 minutes." };
}

const hhmmOrEmpty = z.union([z.literal(""), z.string().regex(/^\d{2}:\d{2}$/, "Pick a time.")]).optional().transform((v) => v || null);
const staffSecuritySchema = z.object({
  staff_pin_required: z.boolean(),
  staff_photo: z.boolean(),
  staff_alerts: z.boolean(),
  staff_from: hhmmOrEmpty,
  staff_until: hhmmOrEmpty,
}).refine((v) => (v.staff_from === null) === (v.staff_until === null), { message: "Set both times, or leave both empty.", path: ["staff_until"] });

/** Staff check-in security: PIN after the card, a kiosk photo, alerts, and the hours staff may check in. */
export async function saveStaffSecurity(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const parsed = staffSecuritySchema.safeParse({
    staff_pin_required: formData.get("staff_pin_required") === "on", staff_photo: formData.get("staff_photo") === "on", staff_alerts: formData.get("staff_alerts") === "on",
    staff_from: formData.get("staff_from") ?? "", staff_until: formData.get("staff_until") ?? "",
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const supabase = await createClient();
  const { error } = await supabase.from("schools").update(parsed.data).eq("id", user.schoolId);
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "school.staff_security", entity: "schools", entityId: user.schoolId, details: parsed.data });
  revalidatePath("/settings");
  return { ok: "Staff check-in security saved. Kiosks use it from the next tap." };
}

const breakMinutes = z.coerce.number({ message: "Enter minutes." }).int("Whole minutes.").min(5, "5 to 480 minutes.").max(480, "5 to 480 minutes.");
const staffBreaksSchema = z.object({
  lunch_minutes: breakMinutes, meeting_minutes: breakMinutes, errand_minutes: breakMinutes, other_minutes: breakMinutes,
  note_after_minutes: z.coerce.number({ message: "Enter minutes." }).int("Whole minutes.").min(0, "0 to 240 minutes.").max(240, "0 to 240 minutes."),
});

/** Offices: the limit for each reason for stepping out, and when the manager gets a dashboard note. */
export async function saveStaffBreaks(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const db = createAdminClient();
  if (!isAdminRole(user.role) || user.schoolKind !== "organisation" || !(await schoolHas(db, user.schoolId, "staff_breaks"))) return { errors: { _form: "Stepping out isn't switched on." } };
  const parsed = staffBreaksSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { error } = await db.from("staff_break_settings").upsert({ school_id: user.schoolId, ...parsed.data, updated_by: user.id, updated_at: new Date().toISOString() });
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "staff_breaks.settings", entity: "staff_break_settings", entityId: user.schoolId, details: parsed.data });
  revalidatePath("/settings");
  return { ok: "Saved. Kiosks use these limits from the next tap." };
}

const photoSnapSchema = z.object({
  retention_days: z.coerce.number({ message: "Enter a number of days." }).int("Whole days.").min(1, "1 to 365 days.").max(365, "1 to 365 days."),
});

/** Photo at every tap: how long photos are kept, and whether the adult at pickup is snapped too. */
export async function savePhotoSnap(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const parsed = photoSnapSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const row = {
    school_id: user.schoolId, retention_days: parsed.data.retention_days, snap_adults: formData.get("snap_adults") === "on",
    updated_by: user.id, updated_at: new Date().toISOString(),
  };
  // Written by the server only (the table is read-only to signed-in users); scoped to the user's own school.
  const { error } = await createAdminClient().from("photo_snap_settings").upsert(row, { onConflict: "school_id" });
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "photo_snap.update", entity: "photo_snap_settings", entityId: user.schoolId, details: { retention_days: row.retention_days, snap_adults: row.snap_adults } });
  revalidatePath("/settings");
  return { ok: `Tap photos are kept ${row.retention_days} day${row.retention_days === 1 ? "" : "s"}.` };
}

const walletSettingsSchema = z.object({
  min_topup: z.coerce.number({ message: "Enter an amount in naira." }).int("Whole naira.").min(100, "At least ₦100.").max(100_000, "At most ₦100,000."),
  max_topup: z.coerce.number({ message: "Enter an amount in naira." }).int("Whole naira.").min(100, "At least ₦100.").max(1_000_000, "At most ₦1,000,000."),
  daily_limit: z.coerce.number({ message: "Enter an amount in naira." }).int("Whole naira.").min(0).max(100_000, "At most ₦100,000."),
  offline_limit: z.coerce.number({ message: "Enter an amount in naira." }).int("Whole naira.").min(0).max(10_000, "At most ₦10,000."),
  refund_window: z.coerce.number({ message: "Enter minutes." }).int("Whole minutes.").min(0).max(10_080, "At most a week (10,080 minutes)."),
  settlement_weekday: z.coerce.number().int().min(0).max(6),
}).refine((v) => v.max_topup >= v.min_topup, { path: ["max_topup"], message: "Must be at least the smallest top-up." });

/** Cashless wallet: top-up limits, a child's default daily spend and the till's offline limit (naira on the form, kobo in the database). */
export async function saveWalletSettings(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  if (!(await schoolHas(createAdminClient(), user.schoolId, "wallet"))) return { errors: { _form: "The wallet isn't part of your package." } };
  const parsed = walletSettingsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const row = {
    school_id: user.schoolId, min_topup_kobo: parsed.data.min_topup * 100, max_topup_kobo: parsed.data.max_topup * 100,
    default_daily_limit_kobo: parsed.data.daily_limit * 100, offline_limit_kobo: parsed.data.offline_limit * 100,
    refund_window_minutes: parsed.data.refund_window, settlement_weekday: parsed.data.settlement_weekday,
    updated_by: user.id, updated_at: new Date().toISOString(),
  };
  // Written by the server only (the table is read-only to signed-in users); scoped to the user's own school.
  const { error } = await createAdminClient().from("wallet_settings").upsert(row, { onConflict: "school_id" });
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "wallet_settings.update", entity: "wallet_settings", entityId: user.schoolId, details: { min_topup_kobo: row.min_topup_kobo, max_topup_kobo: row.max_topup_kobo, default_daily_limit_kobo: row.default_daily_limit_kobo, offline_limit_kobo: row.offline_limit_kobo, refund_window_minutes: row.refund_window_minutes, settlement_weekday: row.settlement_weekday } });
  revalidatePath("/settings");
  return { ok: "Wallet settings saved." };
}

const phoneOrEmpty = z.string().trim().max(20).transform((v, ctx) => {
  if (!v) return null;
  const p = normaliseNgPhone(v);
  if (!p) { ctx.addIssue({ code: "custom", message: "Enter a Nigerian mobile number, e.g. 0803 123 4567." }); return z.NEVER; }
  return p;
});
const briefingSchema = z.object({
  enabled: z.boolean(),
  weekends: z.boolean(),
  send_time: z.string().regex(/^\d{2}:\d{2}$/, "Pick a time.").refine((t) => t >= "05:00" && t <= "12:00", "Between 5:00 and 12:00."),
  phone_1: phoneOrEmpty,
  phone_2: phoneOrEmpty,
});

const churchAlertSchema = z.object({ head_phone: phoneOrEmpty, pastor_phone: phoneOrEmpty, tell_parents: z.boolean(), summary_enabled: z.boolean() });

/** Who a church tells after its services: the children's church head (a child still waiting) and the pastor (the summary). */
export async function saveChurchAlerts(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const db = createAdminClient();
  if (user.schoolKind !== "church" || !(await schoolHas(db, user.schoolId, "church_checkin"))) return { errors: { _form: "Children's check-in isn't switched on." } };
  const parsed = churchAlertSchema.safeParse({
    head_phone: formData.get("head_phone") ?? "", pastor_phone: formData.get("pastor_phone") ?? "",
    tell_parents: formData.get("tell_parents") === "on", summary_enabled: formData.get("summary_enabled") === "on",
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { head_phone, tell_parents, pastor_phone, summary_enabled } = parsed.data;
  // Without the pastor's part in the package, its fields aren't on the form: leave them as they are.
  const reports = await schoolHas(db, user.schoolId, "church_reports");
  const { error } = await db.from("church_alert_settings").upsert({ school_id: user.schoolId, head_phone, tell_parents, ...(reports ? { pastor_phone, summary_enabled } : {}), updated_by: user.id, updated_at: new Date().toISOString() }, { onConflict: "school_id" });
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "church.alerts", entity: "church_alert_settings", entityId: user.schoolId, details: { head: !!head_phone, tell_parents, ...(reports ? { pastor: !!pastor_phone, summary_enabled } : {}) } });
  revalidatePath("/settings");
  return { ok: "Saved." };
}

/** Sends the last service day's summary to the pastor now, to see what it looks like. */
export async function sendSummaryTest(): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const db = createAdminClient();
  if (user.schoolKind !== "church" || !(await schoolHas(db, user.schoolId, "church_reports"))) return { errors: { _form: "The summary isn't part of your package." } };
  if (!(await checkRateLimitShared(`church-summary-test:${user.schoolId}`, { max: 3, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "You've sent 3 tests this hour. Please try later." } };
  const day = await lastServiceDay(db, user.schoolId);
  if (!day) return { errors: { _form: "No child has been checked in yet, so there is nothing to sum up." } };
  if (!(await queueSummary(db, user.schoolId, day, new Date(), true))) return { errors: { _form: "Save the pastor's WhatsApp number first." } };
  await processOutbox(db, { schoolId: user.schoolId, limit: 5 }).catch(() => undefined);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "church.summary_test", entity: "church_alert_settings", entityId: user.schoolId });
  return { ok: "Test summary on its way to the pastor." };
}

/** The morning briefing: on or off, the time, weekends, and up to two numbers besides the director's. */
export async function saveBriefing(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "briefing"))) return { errors: { _form: "The morning briefing isn't part of your package." } };
  const parsed = briefingSchema.safeParse({
    enabled: formData.get("enabled") === "on", weekends: formData.get("weekends") === "on", send_time: formData.get("send_time"),
    phone_1: formData.get("phone_1") ?? "", phone_2: formData.get("phone_2") ?? "",
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const extra = [...new Set([parsed.data.phone_1, parsed.data.phone_2].filter((p): p is string => !!p))];
  const row = { enabled: parsed.data.enabled, weekends: parsed.data.weekends, send_time: parsed.data.send_time, extra_phones: extra };
  const { error } = await db.from("briefing_settings").upsert({ school_id: user.schoolId, ...row, updated_by: user.id, updated_at: new Date().toISOString() }, { onConflict: "school_id" });
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "briefing.update", entity: "briefing_settings", entityId: user.schoolId, details: { ...row, extra_phones: extra.length } });
  revalidatePath("/settings");
  return { ok: parsed.data.enabled ? `Morning briefing on, at ${parsed.data.send_time}.` : "Morning briefing off." };
}

/** Sends today's briefing so far to every recipient now, to see what it looks like. */
export async function sendBriefingTest(): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "briefing"))) return { errors: { _form: "The morning briefing isn't part of your package." } };
  if (!(await checkRateLimitShared(`briefing-test:${user.schoolId}`, { max: 3, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "You've sent 3 tests this hour. Please try later." } };
  const n = await queueBriefing(db, user.schoolId, { test: true });
  if (!n) return { errors: { _form: "Add the director's phone (Lessons → Setup) or another number first." } };
  await processOutbox(db, { schoolId: user.schoolId, limit: 5 }).catch(() => undefined);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "briefing.test", entity: "briefing_settings", entityId: user.schoolId, details: { recipients: n } });
  return { ok: `Test sent to ${n} number${n === 1 ? "" : "s"}.` };
}
