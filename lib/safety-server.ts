import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { friendlyTime } from "@/lib/time";
import { processOutbox } from "@/lib/alerts";
import { safetyAlertVars, type HelpWord, type SafetyAlertKind, type SafetyRole } from "@/lib/safety";

type Db = SupabaseClient;

export type SafetyPerson = { userId: string; name: string; role: SafetyRole; position: number; phone: string };

export async function safetyPeople(db: Db, schoolId: string): Promise<SafetyPerson[]> {
  const { data } = await db.from("safety_people").select("user_id, role, position, phone, users(name)").eq("school_id", schoolId).order("role").order("position");
  return (data ?? []).map((p) => ({ userId: p.user_id as string, name: (p.users as unknown as { name: string } | null)?.name ?? "", role: p.role as SafetyRole, position: p.position as number, phone: p.phone as string }));
}

/** The signed-in user's safety role at their school, or null (most staff). Feature must be on too. */
export async function safetyRoleOf(db: Db, schoolId: string, userId: string): Promise<SafetyRole | null> {
  if (!(await schoolHas(db, schoolId, "child_safety"))) return null;
  const { data } = await db.from("safety_people").select("role").eq("school_id", schoolId).eq("user_id", userId).maybeSingle();
  return (data?.role as SafetyRole | undefined) ?? null;
}

/** One row in the insert-only safety audit. Every read and action on help requests and incidents. */
export async function safetyAudit(db: Db, o: { schoolId: string; actorId: string | null; action: string; entity: "help_request" | "incident" | "student" | "settings"; entityId?: string | null }) {
  const { error } = await db.from("safety_audit").insert({ school_id: o.schoolId, actor_id: o.actorId, action: o.action, entity: o.entity, entity_id: o.entityId ?? null });
  if (error) throw new Error(`safety audit: ${error.code}`); // never act without the record
}

/** WhatsApp the safety leads (or the principal): only that something happened and where to look. */
export async function alertPeople(db: Db, schoolId: string, roles: SafetyRole[], o: { time: string; place: string; escalated: boolean; key: string; sendNow: boolean; kind?: SafetyAlertKind }) {
  const [{ data: school }, people] = await Promise.all([db.from("schools").select("name").eq("id", schoolId).single(), safetyPeople(db, schoolId)]);
  const to = people.filter((p) => roles.includes(p.role));
  if (!school || !to.length) return 0;
  const { text, vars } = safetyAlertVars({ school: school.name as string, time: o.time, place: o.place, escalated: o.escalated, kind: o.kind });
  const rows = to.map((p) => ({ school_id: schoolId, phone: p.phone, type: "safety_alert", message: text, vars, dedupe_key: `${o.key}:${p.userId}` }));
  const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (error) { console.error("safety alert", error.code); return 0; }
  // Straight away, not on the next 2-minute run.
  if (o.sendNow) await processOutbox(db, { limit: 20, schoolId }).catch((e) => console.error("safety alert send", (e as Error).message));
  return rows.length;
}

/**
 * A child pressed "I need to talk". Records it and tells the safety leads at once. The device and the child's tap
 * have been checked by the caller. Returns true when recorded (or already recorded: the same client id).
 */
export async function createHelpRequest(db: Db, o: { schoolId: string; studentId: string; classId: string | null; deviceId: string; deviceName: string; source: "class_reader" | "gate"; word: HelpWord | null; clientId: string; tz: string; sendNow?: boolean }): Promise<boolean> {
  if (!(await schoolHas(db, o.schoolId, "child_safety"))) return false;
  const { data, error } = await db.from("help_requests").insert({
    school_id: o.schoolId, student_id: o.studentId, class_id: o.classId, device_id: o.deviceId, source: o.source, word: o.word, client_id: o.clientId,
  }).select("id, created_at").single();
  if (error) {
    if (error.code !== "23505") { console.error("help request", error.code); return false; }
    // The same press again with the word the child then chose: add it (only once, and only to their own request).
    if (o.word) await db.from("help_requests").update({ word: o.word }).eq("client_id", o.clientId).eq("student_id", o.studentId).is("word", null);
    return true;
  }
  await safetyAudit(db, { schoolId: o.schoolId, actorId: null, action: "help.created", entity: "help_request", entityId: data.id as string });
  await alertPeople(db, o.schoolId, ["lead"], { time: friendlyTime(data.created_at as string, o.tz), place: o.deviceName, escalated: false, key: `help:${data.id}`, sendNow: o.sendNow !== false });
  return true;
}

/** Requests nobody opened in time go to the principal (run by the send job every 2 minutes). */
export async function escalateHelpRequests(db: Db, now = new Date(), onlySchool: string | null = null, sendNow = true): Promise<number> {
  let q = db.from("help_requests").select("id, school_id, created_at, devices(name), schools(timezone)").eq("status", "new").is("escalated_at", null).order("created_at").limit(200);
  if (onlySchool) q = q.eq("school_id", onlySchool);
  const { data } = await q;
  let n = 0;
  const limits = new Map<string, number>();
  for (const r of data ?? []) {
    const schoolId = r.school_id as string;
    if (!limits.has(schoolId)) {
      const { data: s } = await db.from("safety_settings").select("open_within_minutes").eq("school_id", schoolId).maybeSingle();
      limits.set(schoolId, (s?.open_within_minutes as number | undefined) ?? 30);
    }
    if (now.getTime() - Date.parse(r.created_at as string) < limits.get(schoolId)! * 60_000) continue;
    const { data: claimed } = await db.from("help_requests").update({ escalated_at: now.toISOString() }).eq("id", r.id).eq("status", "new").is("escalated_at", null).select("id");
    if (!claimed?.length) continue;
    await safetyAudit(db, { schoolId, actorId: null, action: "help.escalated", entity: "help_request", entityId: r.id as string });
    const tz = (r.schools as unknown as { timezone: string } | null)?.timezone ?? "Africa/Lagos";
    await alertPeople(db, schoolId, ["principal"], { time: friendlyTime(r.created_at as string, tz), place: (r.devices as unknown as { name: string } | null)?.name ?? "a TapIn reader", escalated: true, key: `help-escalate:${r.id}`, sendNow });
    n++;
  }
  return n;
}

export type HelpRow = {
  id: string; created_at: string; status: "new" | "open" | "closed"; word: HelpWord | null; source: string; escalated_at: string | null;
  opened_at: string | null; outcome: string | null; parent_told: boolean | null; parent_told_by: string | null; parent_reason: string | null; closed_at: string | null;
  student_id: string; child: string; className: string | null; place: string | null; openedBy: string | null; closedBy: string | null;
};

const HELP_COLS = "id, created_at, status, word, source, escalated_at, opened_at, outcome, parent_told, parent_told_by, parent_reason, closed_at, student_id, students(first_name, last_name), classes(name), devices(name), opener:users!help_requests_opened_by_fkey(name), closer:users!help_requests_closed_by_fkey(name)";
function toRow(r: Record<string, unknown>): HelpRow {
  const st = r.students as { first_name: string; last_name: string } | null;
  return {
    id: r.id as string, created_at: r.created_at as string, status: r.status as HelpRow["status"], word: (r.word as HelpWord | null) ?? null, source: r.source as string,
    escalated_at: (r.escalated_at as string | null) ?? null, opened_at: (r.opened_at as string | null) ?? null, outcome: (r.outcome as string | null) ?? null,
    parent_told: (r.parent_told as boolean | null) ?? null, parent_told_by: (r.parent_told_by as string | null) ?? null, parent_reason: (r.parent_reason as string | null) ?? null,
    closed_at: (r.closed_at as string | null) ?? null, student_id: r.student_id as string,
    child: st ? `${st.first_name} ${st.last_name}` : "A student", className: (r.classes as { name: string } | null)?.name ?? null,
    place: (r.devices as { name: string } | null)?.name ?? null, openedBy: (r.opener as { name: string } | null)?.name ?? null, closedBy: (r.closer as { name: string } | null)?.name ?? null,
  };
}

/** The list for a safety person (audited). */
export async function listHelpRequests(db: Db, schoolId: string, actorId: string): Promise<HelpRow[]> {
  await safetyAudit(db, { schoolId, actorId, action: "help.list", entity: "help_request" });
  const { data } = await db.from("help_requests").select(HELP_COLS).eq("school_id", schoolId).order("created_at", { ascending: false }).limit(200);
  return (data ?? []).map((r) => toRow(r as Record<string, unknown>));
}

/** One request, opened by a safety person (audited; the first open stops the escalation clock). */
export async function openHelpRequest(db: Db, schoolId: string, id: string, actorId: string): Promise<HelpRow | null> {
  const { data: exists } = await db.from("help_requests").select("id").eq("id", id).eq("school_id", schoolId).maybeSingle();
  if (!exists) return null;
  await safetyAudit(db, { schoolId, actorId, action: "help.view", entity: "help_request", entityId: id });
  await db.from("help_requests").update({ status: "open", opened_by: actorId, opened_at: new Date().toISOString() }).eq("id", id).eq("status", "new");
  const { data } = await db.from("help_requests").select(HELP_COLS).eq("id", id).single();
  return data ? toRow(data as Record<string, unknown>) : null;
}

/** The safety lead's record: what happened and whether (and by whom, and why) the parents were told. */
export async function closeHelpRequest(db: Db, o: { schoolId: string; id: string; actorId: string; outcome: string; parentTold: boolean; parentToldBy: string | null; reason: string }): Promise<boolean> {
  const { data } = await db.from("help_requests").update({
    status: "closed", outcome: o.outcome, parent_told: o.parentTold, parent_told_by: o.parentTold ? o.parentToldBy : null, parent_reason: o.reason,
    closed_by: o.actorId, closed_at: new Date().toISOString(),
  }).eq("id", o.id).eq("school_id", o.schoolId).eq("status", "open").select("id");
  if (!data?.length) return false;
  await safetyAudit(db, { schoolId: o.schoolId, actorId: o.actorId, action: o.parentTold ? "help.closed_parent_told" : "help.closed_parent_not_told", entity: "help_request", entityId: o.id });
  return true;
}

/** The audit trail for the principal (itself audited). */
export async function readSafetyAudit(db: Db, schoolId: string, actorId: string) {
  await safetyAudit(db, { schoolId, actorId, action: "audit.view", entity: "settings" });
  const { data } = await db.from("safety_audit").select("id, action, entity, entity_id, created_at, users(name)").eq("school_id", schoolId).order("created_at", { ascending: false }).limit(300);
  return (data ?? []).map((r) => ({ id: r.id as number, action: r.action as string, entity: r.entity as string, entityId: (r.entity_id as string | null) ?? null, at: r.created_at as string, who: (r.users as unknown as { name: string } | null)?.name ?? "TapIn" }));
}
