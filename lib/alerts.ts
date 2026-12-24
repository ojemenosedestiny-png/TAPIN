/**
 * Alerts (build plan §5): every message is created by the server, saved to sms_logs first,
 * then sent through Termii. Nothing is sent from the kiosk.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { greetingForHour } from "@/lib/greeting";
import { friendlyTime, localDate, localHour, localTime } from "@/lib/time";
import { busDepartureMessage } from "@/lib/handover";
import { messagingApi, sendSms, sendWhatsAppTemplate, termiiConfig, whatsappTemplateFor, whatsappReady, type SendResult } from "@/lib/termii";
import { parseMetaTemplate, sendMetaPhotoTemplate, templateUnavailable, uploadMetaImage } from "@/lib/meta-whatsapp";
import { PHOTO_BUCKET } from "@/lib/photos";
import { PHOTO_HOLD_MS, photoTemplateType } from "@/lib/tap-photos";
import { schoolHas } from "@/lib/plans";

export * from "@/lib/alert-rules";
import { alertForTap, chooseChannel, noticeData, whatsappData, inQuietHours, quietEndsAt, renderTemplate, MAX_ATTEMPTS, MESSAGE_TTL_MS, RETRY_DELAY_MS, type AlertSettings } from "@/lib/alert-rules";

type Db = SupabaseClient;

/** Receipts for money, and messages a child's safety depends on: sent whatever the hour and the month's allowance. */
export const TRANSACTIONAL_TYPES = new Set(["topup", "withdrawal", "refund", "vendor_paid", "safety_alert",
  "church_checkin", "church_pass", "church_pickup", "church_call", "church_uncollected", "bus_alert", "admission_received"]); // a vigil's pickup codes can't wait for morning
/** When a waiting message is no longer worth sending. "Please come now" is wrong half an hour later; a church's summary after an evening service waits for the morning. */
function keepFor(type: string, vars: Record<string, unknown> | null): number {
  if (type === "church_call" || type === "church_uncollected") return 20 * 60_000;
  return type === "briefing" && vars?.summary ? 18 * 3_600_000 : MESSAGE_TTL_MS;
}

/**
 * Queues the guardian SMS for a student's tap. Called by /api/tap; the dedupe key
 * (student + date + type + guardian) means a second arrival SMS for the same day is never created.
 */
export async function queueTapAlerts(db: Db, opts: {
  school: { id: string; name: string; timezone: string };
  student: { id: string; firstName: string; fullName: string; classId: string | null; className: string | null };
  action: "signed_in" | "signed_out";
  late: boolean;
  tappedAt: Date;
  early?: boolean;
  reason?: string;
  /** Bus children: "left school on the bus" instead of the departure message. */
  bus?: boolean;
  /** Only the dashboard notice (late arrival); the parent's message comes later (drop-off handover). */
  notifyOnly?: boolean;
  /** The tap: when the kiosk sends its photo, the alert carries it (photo consent and "Photo at every tap" on). */
  tapId?: number | null;
}): Promise<number> {
  const { school, student, tappedAt } = opts;
  // A failed read or write throws (it is not "nothing to send"): the caller tries again, and the dedupe key keeps
  // a second try from making a second message.
  const { data: settings, error: settingsErr } = await db.from("alert_settings").select("*").eq("school_id", school.id).maybeSingle();
  if (settingsErr) throw new Error("alert settings: " + (settingsErr.code ?? settingsErr.message));
  if (!settings) return 0;
  const type = alertForTap(opts.action, opts.late, settings as AlertSettings, opts.early);
  const date = localDate(tappedAt, school.timezone);
  const time = friendlyTime(tappedAt, school.timezone);

  // Late arrival also goes to the class teacher's dashboard (and the admin's).
  if (opts.action === "signed_in" && opts.late) {
    await db.from("notifications").insert({
      school_id: school.id, kind: "late_arrival", class_id: student.classId,
      message: `${student.fullName}${student.className ? ` (${student.className})` : ""} arrived late at ${time}.`,
      dedupe_key: `late:${student.id}:${date}`,
    }).then(({ error }) => error && error.code !== "23505" && console.error("late notification", error));
  }
  if (!type || opts.notifyOnly) return 0;
  const bus = !!opts.bus && opts.action === "signed_out" && type === "departure";

  const { data: links, error: linksErr } = await db.from("student_guardians").select("guardians(id, phone)").eq("student_id", student.id);
  if (linksErr) throw new Error("guardians: " + (linksErr.code ?? linksErr.message));
  const guardians = (links ?? []).map((l) => l.guardians as unknown as { id: string; phone: string }).filter(Boolean);
  if (!guardians.length) return 0;

  // Photo at every tap: the alert waits a few seconds for the kiosk's photo (released as soon as it arrives).
  const alertType = bus ? "bus" : type;
  const withPhoto = !!opts.tapId && !!whatsappTemplateFor(photoTemplateType(alertType))
    && (await schoolHas(db, school.id, "photo_snap"))
    && !!(await db.from("students").select("consent_at").eq("id", student.id).maybeSingle()).data?.consent_at;
  // Already stored (a late message, or a synced offline tap whose photo came first): no need to wait.
  const photoReady = withPhoto && !!(await db.from("tap_events").select("photo_path").eq("id", opts.tapId!).maybeSingle()).data?.photo_path;

  const template = (settings as AlertSettings)[`${type}_template`];
  const message = bus ? busDepartureMessage({ child: student.fullName, time, school: school.name }) : renderTemplate(template, {
    greeting: greetingForHour(localHour(tappedAt, school.timezone)),
    full_name: student.fullName, first_name: student.firstName, school: school.name, time, reason: opts.reason ?? "",
    date: new Intl.DateTimeFormat("en-NG", { weekday: "long", day: "numeric", month: "long", timeZone: school.timezone }).format(tappedAt),
  });

  const { data, error } = await db.from("sms_logs").upsert(
    guardians.map((g) => ({
      school_id: school.id, student_id: student.id, guardian_id: g.id, phone: g.phone, message, type: bus ? "bus" : type,
      dedupe_key: `${student.id}:${date}:${bus ? "bus" : type}:${g.id}`,
      vars: { "1": student.fullName, "2": school.name, "3": time, ...(opts.reason ? { "4": opts.reason } : {}), ...(withPhoto ? { photo_tap: String(opts.tapId) } : {}) },
      ...(withPhoto && !photoReady ? { next_attempt_at: new Date(Date.now() + PHOTO_HOLD_MS).toISOString() } : {}),
    })),
    { onConflict: "dedupe_key", ignoreDuplicates: true },
  ).select("id");
  if (error) throw new Error("queue sms: " + (error.code ?? error.message));
  return data?.length ?? 0;
}

/** queueTapAlerts, tried up to three times: a busy database for a second or two must not cost a parent their message. */
export function queueTapAlertsWithRetry(db: Db, opts: Parameters<typeof queueTapAlerts>[1], waits: number[] = [1_000, 4_000]): Promise<number> {
  return withRetries(() => queueTapAlerts(db, opts), waits);
}

/** Runs fn; on failure waits and tries again, once per entry in waits. The last failure is thrown. */
export async function withRetries<T>(fn: () => Promise<T>, waits: number[], sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= waits.length) throw e;
      await sleep(waits[attempt]!);
    }
  }
}

/** Sending an alert with its tap photo: turn a stored photo into a WhatsApp media id, then send the photo template. */
export type PhotoSender = {
  media: (path: string) => Promise<string | null>;
  send: (to: string, templateId: string, data: Record<string, string>, mediaId: string) => Promise<SendResult>;
};

/** The real thing: the photo from the private bucket, uploaded privately to Meta (never a public link). */
export function metaPhotoSender(db: Db): PhotoSender {
  return {
    media: async (path) => {
      const { data, error } = await db.storage.from(PHOTO_BUCKET).download(path);
      if (error || !data) return null;
      const up = await uploadMetaImage(new Uint8Array(await data.arrayBuffer()));
      if (!up.ok) console.error("photo upload to WhatsApp", up.error);
      return up.ok ? up.id : null;
    },
    send: async (to, templateId, data, mediaId) => {
      const t = parseMetaTemplate(templateId);
      return t ? sendMetaPhotoTemplate(to, t, data, mediaId) : { ok: false, error: "Bad WhatsApp template name", retryable: false };
    },
  };
}

export type ProcessResult = { sent: number; failed: number; retrying: number; skipped: number; held: number; notConfigured: boolean };

/**
 * Sends due messages: claims a batch (safe with several senders), applies quiet hours,
 * the monthly allowance and message expiry, then sends through Termii.
 * Failures retry up to 3 times, 2 minutes apart, then show as failed in the dashboard.
 */
/**
 * Meta accepted a message but couldn't deliver it after all (its webhook reports "failed" later): the log stops saying
 * "sent", keeps Meta's reason, and the school is told, as for a message refused straight away.
 */
export async function recordDeliveryFailures(db: Db, failures: { id: string; reason: string }[]): Promise<number> {
  let marked = 0;
  for (const f of failures.slice(0, 50)) {
    const { data, error } = await db.from("sms_logs")
      .update({ status: "failed", last_error: `WhatsApp could not deliver it: ${f.reason}`.slice(0, 300) })
      .eq("provider_message_id", f.id).eq("status", "sent").select("id, school_id, phone");
    if (error) { console.error("delivery failure", error.code); continue; }
    for (const row of (data ?? []) as { id: string; school_id: string; phone: string }[]) {
      marked++;
      await db.from("notifications").insert({
        school_id: row.school_id, kind: "sms_failed",
        message: `A message to ${row.phone} could not be delivered: ${f.reason}`,
        dedupe_key: `smsfail:${row.id}`,
      }).then(() => {});
    }
  }
  return marked;
}

export async function processOutbox(db: Db, { limit = 50, send = sendSms, sendWa = sendWhatsAppTemplate, templateFor = whatsappTemplateFor, now = () => new Date(), schoolId = null, photo = metaPhotoSender(db) }: {
  limit?: number; send?: typeof sendSms; sendWa?: typeof sendWhatsAppTemplate; templateFor?: typeof whatsappTemplateFor; now?: () => Date; schoolId?: string | null; photo?: PhotoSender;
} = {}): Promise<ProcessResult> {
  const result: ProcessResult = { sent: 0, failed: 0, retrying: 0, skipped: 0, held: 0, notConfigured: false };
  const api = messagingApi();
  if (!api || (!termiiConfig() && !whatsappReady())) {
    result.notConfigured = true;
    return result; // leave everything queued; expiry drops stale messages once SMS or WhatsApp is set up
  }

  const { data: batch, error } = await db.rpc("claim_sms", { p_limit: limit, p_school: schoolId });
  if (error) throw error;
  const rows = (batch ?? []) as {
    id: string; school_id: string; guardian_id: string | null; phone: string; message: string; type: string;
    attempts: number; created_at: string; vars: Record<string, unknown> | null;
  }[];
  if (!rows.length) return result;
  const guardianIds = [...new Set(rows.map((r) => r.guardian_id).filter((g): g is string => !!g))];
  const { data: guardians } = guardianIds.length ? await db.from("guardians").select("id, channel").in("id", guardianIds) : { data: [] };
  const channelOf = new Map(((guardians ?? []) as { id: string; channel: string }[]).map((g) => [g.id, g.channel]));

  const schoolIds = [...new Set(rows.map((r) => r.school_id))];
  const [{ data: schools }, { data: settings }] = await Promise.all([
    db.from("schools").select("id, name, timezone, sms_sender_name").in("id", schoolIds),
    db.from("alert_settings").select("school_id, quiet_start, quiet_end, monthly_allowance").in("school_id", schoolIds),
  ]);
  const schoolById = new Map((schools ?? []).map((s) => [s.id, s]));
  // Tap photos for alerts that carry one (vars.photo_tap): looked up once, uploaded to WhatsApp once per photo.
  const photoTaps = [...new Set(rows.map((r) => Number(r.vars?.photo_tap)).filter((n) => Number.isSafeInteger(n) && n > 0))];
  const { data: photoRows } = photoTaps.length ? await db.from("tap_events").select("id, photo_path").in("id", photoTaps).not("photo_path", "is", null) : { data: [] };
  const photoOf = new Map(((photoRows ?? []) as { id: number; photo_path: string }[]).map((p) => [String(p.id), p.photo_path]));
  const mediaOf = new Map<string, Promise<string | null>>();
  const settingsById = new Map((settings ?? []).map((s) => [s.school_id, s]));
  const usedThisMonth = new Map<string, number>();
  for (const id of schoolIds) {
    const { data: used } = await db.rpc("sms_sent_this_month", { p_school: id });
    usedThisMonth.set(id, (used as number) ?? 0);
  }

  for (const row of rows) {
    const school = schoolById.get(row.school_id);
    const s = settingsById.get(row.school_id);
    const t = now();
    const update = (patch: Record<string, unknown>) => db.from("sms_logs").update({ sending_started_at: null, ...patch }).eq("id", row.id);

    if (!school || !s) { await update({ status: "skipped", last_error: "School not found" }); result.skipped++; continue; }

    if (t.getTime() - new Date(row.created_at).getTime() > keepFor(row.type, row.vars)) {
      await update({ status: "skipped", last_error: "Expired: too old to be useful" });
      result.skipped++;
      continue;
    }
    // Money receipts go at once and always: not held for quiet hours, not stopped by the SMS allowance.
    const transactional = TRANSACTIONAL_TYPES.has(row.type);
    if (!transactional && inQuietHours(localTime(t, school.timezone), s.quiet_start, s.quiet_end)) {
      await update({ status: "queued", next_attempt_at: quietEndsAt(t, s.quiet_end, school.timezone).toISOString() });
      result.held++;
      continue;
    }
    const used = usedThisMonth.get(row.school_id) ?? 0;
    if (!transactional && used >= s.monthly_allowance) {
      await update({ status: "skipped", last_error: "Monthly message allowance used up" });
      await db.from("notifications").insert({
        school_id: row.school_id, kind: "allowance",
        message: `The message allowance of ${s.monthly_allowance} for this month is used up. Messages are not being sent.`,
        dedupe_key: `allowance:${row.school_id}:${localDate(t, school.timezone).slice(0, 7)}`,
      }).then(() => {});
      result.skipped++;
      continue;
    }

    const cfg = termiiConfig(school.sms_sender_name);
    // WhatsApp when the guardian chose it, or for everyone while SMS has no approved sender ID.
    // A definite WhatsApp failure falls back to SMS at once, when SMS is available.
    // No template of its own: the general notice template carries the message text.
    const own = templateFor(row.type);
    const template = own ?? templateFor("notice");
    const data = own ? whatsappData(row.vars ?? {}) : noticeData(school.name, row.message);
    let channel = chooseChannel(row.guardian_id ? channelOf.get(row.guardian_id) : null, !!template, !!cfg);
    if (!channel) {
      await update({ status: "skipped", last_error: `No WhatsApp template for "${row.type}" messages, and no general notice template (WHATSAPP_TEMPLATE_NOTICE)` });
      result.skipped++;
      continue;
    }
    // With a photo: the type's photo template (e.g. arrival_photo) when it's set up; otherwise the plain alert.
    const photoPath = channel === "whatsapp" && own ? photoOf.get(String(row.vars?.photo_tap ?? "")) : undefined;
    const photoTemplate = photoPath ? templateFor(photoTemplateType(row.type)) : null;
    let sent: SendResult | null = null;
    if (photoPath && photoTemplate?.deviceId === "meta") {
      if (!mediaOf.has(photoPath)) mediaOf.set(photoPath, photo.media(photoPath).catch(() => null));
      const mediaId = await mediaOf.get(photoPath)!;
      if (mediaId) {
        sent = await photo.send(row.phone, photoTemplate.templateId, whatsappData(row.vars ?? {}), mediaId);
        if (!sent.ok && !sent.retryable) sent = null; // the photo template failed for good: send the plain alert
      }
    }
    sent ??= channel === "whatsapp" ? await sendWa(api, row.phone, template!, data) : await send(cfg!, row.phone, row.message);
    // The type's own template isn't usable at Meta (still in review, rejected, paused…): the general notice carries the
    // message instead, so a parent still hears about a pickup while a new template waits for approval.
    let viaNotice: string | null = null;
    if (channel === "whatsapp" && own && !sent.ok && !sent.retryable && templateUnavailable(sent.error)) {
      const notice = templateFor("notice");
      if (notice && notice.templateId !== own.templateId) {
        viaNotice = sent.error;
        sent = await sendWa(api, row.phone, notice, noticeData(school.name, row.message));
      }
    }
    if (channel === "whatsapp" && !sent.ok && !sent.retryable && cfg) {
      channel = "sms";
      sent = await send(cfg, row.phone, row.message);
    }
    const attempts = row.attempts + 1;
    if (sent.ok) {
      // Sent, but through the general notice: keep why, so the school can see its own template still needs fixing.
      await update({ status: "sent", attempts, channel, sent_at: t.toISOString(), provider_message_id: sent.messageId, last_error: viaNotice ? `Sent with the general notice template. Own template refused: ${viaNotice}`.slice(0, 300) : null });
      usedThisMonth.set(row.school_id, used + 1);
      result.sent++;
    } else if (sent.retryable && attempts < MAX_ATTEMPTS) {
      await update({ status: "queued", attempts, last_error: sent.error, next_attempt_at: new Date(t.getTime() + RETRY_DELAY_MS).toISOString() });
      result.retrying++;
    } else {
      await update({ status: "failed", attempts, last_error: sent.error });
      await db.from("notifications").insert({
        school_id: row.school_id, kind: "sms_failed",
        message: `A message to ${row.phone} could not be sent: ${sent.error}`,
        dedupe_key: `smsfail:${row.id}`,
      }).then(() => {});
      result.failed++;
    }
  }
  return result;
}
