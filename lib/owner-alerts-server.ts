/**
 * Owner alerts sweep (run every 2 minutes by /api/cron/send): finds kiosk, message and backup problems,
 * tells the owner's own WhatsApp when one starts and when it clears, and sends the morning report.
 * Server only. Messages go through the general notice template (WHATSAPP_TEMPLATE_NOTICE), so they reach the
 * owner even when they haven't messaged TapIn in the last 24 hours.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BACKUP_BUCKET, backupIsStale } from "@/lib/backup";
import { deviceStatus } from "@/lib/devices";
import { noticeData } from "@/lib/alert-rules";
import { messagingApi, sendWhatsAppTemplate, whatsappTemplateFor, type SendResult } from "@/lib/termii";
import {
  backupProblem, deviceProblems, incidentLastSeen, isResolved, lagosDate, lagosTime, messageProblem, morningReport, newProblemMessages, reportDue, resolvedText, sameIncident,
  type OfflineDeviceRow, type OpenIncident, type Problem,
} from "@/lib/owner-alerts";
import { errorMessages, errorsToAlert, type ErrorRow } from "@/lib/app-errors";
import { agentReady, expireStaleJobs } from "@/lib/agent-jobs-server";
import { problemAlertText, whatsappHealth, type ProblemRow } from "@/lib/whatsapp-problems";

type Db = SupabaseClient;
export type OwnerSend = (phone: string, text: string) => Promise<SendResult>;

/** Most WhatsApp messages one sweep sends, whatever happens. */
const MAX_PER_SWEEP = 10;

/** Sends one message to the owner through the general notice template, with "TapIn" as the sender name. */
export const sendToOwner: OwnerSend = async (phone, text) => {
  const api = messagingApi();
  const template = whatsappTemplateFor("notice");
  if (!api || !template) return { ok: false, error: "WhatsApp or the general notice template (WHATSAPP_TEMPLATE_NOTICE) isn't set up", retryable: false };
  return sendWhatsAppTemplate(api, phone, template, noticeData("TapIn", text));
};

/** When the problem began: an offline kiosk from its last check-in (so "back after 40 min" is the real gap), the rest from now. */
function openedAt(p: Problem, now: Date): string {
  return p.kind === "device_offline" ? (incidentLastSeen(p.key) ?? now.toISOString()) : now.toISOString();
}

export type SweepResult = { skipped?: string; problems: number; opened: number; resolved: number; sent: number; failed: number; report: boolean };

/**
 * test: for integration tests only. One school's kiosks, a given number, and nothing else (no message or backup
 * check, no morning report, the real settings untouched), so a test can't change or answer the owner's real alerts.
 */
export async function ownerAlertSweep(db: Db, { now = new Date(), send = sendToOwner, test }: { now?: Date; send?: OwnerSend; test?: { schoolId: string; phone: string } } = {}): Promise<SweepResult> {
  const result: SweepResult = { problems: 0, opened: 0, resolved: 0, sent: 0, failed: 0, report: false };
  const { data: real, error: sErr } = test ? { data: null, error: null } : await db.from("owner_alert_settings").select("phone, enabled, daily_report, last_report_on").eq("id", true).maybeSingle();
  if (sErr) return { ...result, skipped: "owner alerts not set up (database not updated yet)" };
  const settings = test ? { phone: test.phone, enabled: true, daily_report: false, last_report_on: null } : real;
  if (!settings?.phone || !settings.enabled) return { ...result, skipped: "no owner number, or alerts are off" };
  const phone = settings.phone as string;
  let budget = MAX_PER_SWEEP;
  const deliver = async (text: string): Promise<SendResult> => {
    if (budget <= 0) return { ok: false, error: "Held: too many messages in one sweep", retryable: true };
    budget--;
    const r = await send(phone, text);
    if (r.ok) result.sent++; else result.failed++;
    return r;
  };

  // 1. What's wrong right now.
  const since30 = new Date(now.getTime() - 30 * 60_000).toISOString();
  const [{ data: offline, error: oErr }, { count: failed30 }, { data: lastFail }] = await Promise.all([
    db.rpc("owner_offline_devices", { p_now: now.toISOString() }),
    db.from("sms_logs").select("id", { count: "exact", head: true }).eq("status", "failed").gte("created_at", since30),
    db.from("sms_logs").select("last_error").eq("status", "failed").gte("created_at", since30).order("created_at", { ascending: false }).limit(1),
  ]);
  if (oErr) return { ...result, skipped: "owner_offline_devices missing (database not updated yet)" };
  const offRows = ((offline ?? []) as OfflineDeviceRow[]).filter((d) => !test || d.school_id === test.schoolId);
  const problems: Problem[] = deviceProblems(offRows, now);
  const msg = test ? null : messageProblem(failed30 ?? 0, (lastFail?.[0]?.last_error as string | undefined) ?? null, now);
  if (msg) problems.push(msg);
  if (!test) {
    const { data: folders } = await db.storage.from(BACKUP_BUCKET).list("", { limit: 100, sortBy: { column: "name", order: "desc" } });
    const latest = (folders ?? []).map((f) => f.name).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().reverse()[0];
    const b = backupProblem(backupIsStale(latest, now.getTime()), latest, now);
    if (b && folders) problems.push(b); // a storage error isn't a missing backup
  }
  result.problems = problems.length;

  // 2. Open incidents: which have cleared?
  let openQ = db.from("owner_incidents").select("id, key, kind, device_id, summary, opened_at, sent_at").is("resolved_at", null).order("opened_at");
  if (test) openQ = openQ.eq("school_id", test.schoolId);
  const { data: openRows } = await openQ;
  const open = (openRows ?? []) as OpenIncident[];
  const deviceIds = [...new Set(open.map((o) => o.device_id).filter((d): d is string => !!d))];
  const { data: devRows } = deviceIds.length
    ? await db.from("devices").select("id, name, last_seen, revoked_at, schools(name)").in("id", deviceIds)
    : { data: [] };
  type DevRow = { id: string; name: string; last_seen: string | null; revoked_at: string | null; schools: { name: string } | { name: string }[] | null };
  const devs = new Map(((devRows ?? []) as DevRow[]).filter((d) => !d.revoked_at).map((d) => [d.id, d]));
  const lastSeen = new Map([...devs].map(([id, d]) => [id, d.last_seen]));
  for (const o of open) {
    if (!isResolved(o, problems, lastSeen)) continue;
    const { data: closed } = await db.from("owner_incidents").update({ resolved_at: now.toISOString() }).eq("id", o.id).is("resolved_at", null).select("id").maybeSingle();
    if (!closed) continue; // another sweep got there first
    result.resolved++;
    if (!o.sent_at) continue; // the owner was never told it started: no "fixed" message either
    const d = o.device_id ? devs.get(o.device_id) : undefined;
    const school = d ? (Array.isArray(d.schools) ? d.schools[0]?.name : d.schools?.name) : undefined;
    const r = await deliver(resolvedText(o, now, school, d?.name));
    await db.from("owner_incidents").update(r.ok ? { resolved_sent_at: now.toISOString(), last_error: null } : { last_error: r.error.slice(0, 300) }).eq("id", o.id);
  }

  // 3. New problems: record, then tell the owner (grouped when many start together).
  const fresh = problems.filter((p) => !open.some((o) => sameIncident(o, p)));
  const recorded: { id: number; p: Problem }[] = [];
  for (const p of fresh) {
    const { data: row } = await db.from("owner_incidents")
      .upsert({ key: p.key, kind: p.kind, school_id: p.schoolId, device_id: p.deviceId, summary: p.text, opened_at: openedAt(p, now) }, { onConflict: "key", ignoreDuplicates: true })
      .select("id").maybeSingle();
    if (row) recorded.push({ id: row.id as number, p });
  }
  result.opened = recorded.length;
  const texts = newProblemMessages(recorded.map((x) => x.p));
  if (texts.length === recorded.length) {
    for (const x of recorded) {
      const r = await deliver(x.p.text);
      await db.from("owner_incidents").update(r.ok ? { sent_at: now.toISOString() } : { last_error: r.error.slice(0, 300) }).eq("id", x.id);
    }
  } else if (texts.length) {
    const r = await deliver(texts[0]);
    const ids = recorded.map((x) => x.id);
    await db.from("owner_incidents").update(r.ok ? { sent_at: now.toISOString() } : { last_error: r.error.slice(0, 300) }).in("id", ids);
  }

  // 4. A problem whose message failed earlier (WhatsApp down for a moment): try again for a while.
  for (const o of open) {
    if (o.sent_at || Date.parse(o.opened_at) < now.getTime() - 45 * 60_000 || !problems.some((p) => sameIncident(o, p))) continue;
    const r = await deliver(o.summary);
    await db.from("owner_incidents").update(r.ok ? { sent_at: now.toISOString(), last_error: null } : { last_error: r.error.slice(0, 300) }).eq("id", o.id);
  }

  // 5. Server errors TapIn recorded (app_errors): new ones, and ones still happening hours later.
  if (!test) {
    const since = new Date(now.getTime() - 30 * 60_000).toISOString();
    const { data: errRows } = await db.from("app_errors")
      .select("id, ref, route, message, count, first_seen, last_seen, alerted_at, alerted_count, status")
      .eq("status", "open").gte("last_seen", since).order("last_seen", { ascending: false }).limit(20);
    const due = errorsToAlert((errRows ?? []) as ErrorRow[], now);
    if (due.length) {
      let allSent = true;
      for (const text of errorMessages(due, lagosTime, agentReady())) allSent = (await deliver(text)).ok && allSent;
      // Marked as told only when every message went, so a failed send is tried again in 2 minutes.
      if (allSent) for (const e of due) await db.from("app_errors").update({ alerted_at: now.toISOString(), alerted_count: e.count }).eq("id", e.id);
    }
  }

  // 5b. Claude fix jobs GitHub never reported back on (each failure goes to the owner).
  if (!test) await expireStaleJobs(db, now, deliver).catch(() => 0);

  // 5c. WhatsApp refusing to deliver (an unpaid Meta bill, an expired token…): one try per problem. It may not arrive
  //     while WhatsApp is blocked, so System health shows it too.
  if (!test) {
    const { data: wpRows } = await db.from("whatsapp_problems").select("code, title, details, link, count, first_seen, last_seen, alerted_at");
    for (const p of whatsappHealth((wpRows ?? []) as ProblemRow[], now).problems) {
      if (!p.blocksAll || (p.alerted_at && Date.parse(p.alerted_at) >= Date.parse(p.first_seen))) continue;
      await db.from("whatsapp_problems").update({ alerted_at: now.toISOString() }).eq("code", p.code);
      await deliver(problemAlertText(p));
    }
  }

  // 6. The morning report, once a day.
  if (settings.daily_report && reportDue(now, (settings.last_report_on as string | null) ?? null)) {
    const since24 = new Date(now.getTime() - 86_400_000).toISOString();
    const [{ count: sites }, { data: all }, { count: failed24 }, { count: stillOpen }] = await Promise.all([
      db.from("schools").select("id", { count: "exact", head: true }),
      db.from("devices").select("name, last_seen, revoked_at, schools(name)").is("revoked_at", null),
      db.from("sms_logs").select("id", { count: "exact", head: true }).eq("status", "failed").gte("created_at", since24),
      db.from("owner_incidents").select("id", { count: "exact", head: true }).is("resolved_at", null),
    ]);
    type AllRow = { name: string; last_seen: string | null; revoked_at: string | null; schools: { name: string } | { name: string }[] | null };
    const devices = ((all ?? []) as AllRow[]).map((d) => ({
      name: d.name, school: (Array.isArray(d.schools) ? d.schools[0]?.name : d.schools?.name) ?? "?", last_seen: d.last_seen,
      online: deviceStatus(d, now.getTime()) === "online",
    }));
    // Claim today's report first, so two sweeps at once can't both send it.
    const { data: claimed } = await db.from("owner_alert_settings").update({ last_report_on: lagosDate(now) }).eq("id", true)
      .or(`last_report_on.is.null,last_report_on.neq.${lagosDate(now)}`).select("id").maybeSingle();
    if (claimed) {
      const r = await deliver(morningReport({ sites: sites ?? 0, devices, failed24h: failed24 ?? 0, openProblems: stillOpen ?? 0 }, now));
      result.report = r.ok;
    }
  }
  return result;
}
