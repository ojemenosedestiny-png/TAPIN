import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { friendlyTime } from "@/lib/time";
import { alertPeople, safetyAudit } from "@/lib/safety-server";
import { incidentNotice, type HelpWord, type IncidentRole, type IncidentType } from "@/lib/safety";

type Db = SupabaseClient;

export type IncidentInput = {
  schoolId: string; type: IncidentType; place: string; happenedAt: Date; note: string | null;
  people: { studentId: string; role: IncidentRole }[];
  source: "dashboard" | "class_reader"; reportedByUser?: string | null; reportedByStaff?: string | null; deviceId?: string | null; sendNow?: boolean;
};

/** A teacher reports an incident. It goes to the safety leads (a WhatsApp with no details), never to parents. */
export async function reportIncident(db: Db, o: IncidentInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!(await schoolHas(db, o.schoolId, "child_safety"))) return { ok: false, error: "Child safety isn't switched on for your school." };
  const people = [...new Map(o.people.map((p) => [p.studentId, p])).values()];
  if (!people.length) return { ok: false, error: "Choose at least one child." };
  const { data: kids } = await db.from("students").select("id").eq("school_id", o.schoolId).in("id", people.map((p) => p.studentId));
  if ((kids ?? []).length !== people.length) return { ok: false, error: "Choose children from your school." };
  const { data, error } = await db.from("incidents").insert({
    school_id: o.schoolId, type: o.type, place: o.place, happened_at: o.happenedAt.toISOString(), note: o.note, source: o.source,
    reported_by_user: o.reportedByUser ?? null, reported_by_staff: o.reportedByStaff ?? null, device_id: o.deviceId ?? null,
  }).select("id, created_at").single();
  if (error) { console.error("incident", error.code); return { ok: false, error: "Couldn't save the report. Please try again." }; }
  const { error: pErr } = await db.from("incident_people").insert(people.map((p) => ({ incident_id: data.id, student_id: p.studentId, school_id: o.schoolId, role: p.role })));
  if (pErr) {
    console.error("incident people", pErr.code);
    await db.from("incidents").delete().eq("id", data.id);
    return { ok: false, error: "Couldn't save the report. Please try again." };
  }
  await safetyAudit(db, { schoolId: o.schoolId, actorId: o.reportedByUser ?? null, action: "incident.reported", entity: "incident", entityId: data.id as string });
  const { data: school } = await db.from("schools").select("timezone").eq("id", o.schoolId).single();
  await alertPeople(db, o.schoolId, ["lead"], { time: friendlyTime(data.created_at as string, (school?.timezone as string) ?? "Africa/Lagos"), place: o.place, escalated: false, kind: "incident", key: `incident:${data.id}`, sendNow: o.sendNow !== false });
  return { ok: true, id: data.id as string };
}

export type IncidentPerson = { studentId: string; child: string; first: string; className: string | null; role: IncidentRole; noticeSentAt: string | null; callRequestedAt: string | null };
export type IncidentRow = {
  id: string; type: IncidentType; place: string; happenedAt: string; note: string | null; source: string; status: "open" | "closed";
  outcome: string | null; createdAt: string; closedAt: string | null; reporter: string | null; people: IncidentPerson[];
};

const COLS = "id, type, place, happened_at, note, source, status, outcome, created_at, closed_at, users:users!incidents_reported_by_user_fkey(name), staff(name), incident_people(student_id, role, notice_sent_at, call_requested_at, students(first_name, last_name, classes(name)))";
function toRow(r: Record<string, unknown>): IncidentRow {
  const people = ((r.incident_people as Record<string, unknown>[]) ?? []).map((p) => {
    const st = p.students as { first_name: string; last_name: string; classes: { name: string } | null } | null;
    return {
      studentId: p.student_id as string, child: st ? `${st.first_name} ${st.last_name}` : "A student", first: st?.first_name ?? "your child",
      className: st?.classes?.name ?? null, role: p.role as IncidentRole, noticeSentAt: (p.notice_sent_at as string | null) ?? null, callRequestedAt: (p.call_requested_at as string | null) ?? null,
    };
  });
  const order: Record<IncidentRole, number> = { affected: 0, involved: 1, witness: 2 };
  people.sort((a, b) => order[a.role] - order[b.role] || a.child.localeCompare(b.child));
  return {
    id: r.id as string, type: r.type as IncidentType, place: r.place as string, happenedAt: r.happened_at as string, note: (r.note as string | null) ?? null,
    source: r.source as string, status: r.status as "open" | "closed", outcome: (r.outcome as string | null) ?? null, createdAt: r.created_at as string,
    closedAt: (r.closed_at as string | null) ?? null, reporter: (r.users as { name: string } | null)?.name ?? (r.staff as { name: string } | null)?.name ?? null, people,
  };
}

export async function listIncidents(db: Db, schoolId: string, actorId: string): Promise<IncidentRow[]> {
  await safetyAudit(db, { schoolId, actorId, action: "incident.list", entity: "incident" });
  const { data } = await db.from("incidents").select(COLS).eq("school_id", schoolId).order("created_at", { ascending: false }).limit(200);
  return (data ?? []).map((r) => toRow(r as Record<string, unknown>));
}

export async function openIncident(db: Db, schoolId: string, id: string, actorId: string): Promise<IncidentRow | null> {
  const { data } = await db.from("incidents").select(COLS).eq("id", id).eq("school_id", schoolId).maybeSingle();
  if (!data) return null;
  await safetyAudit(db, { schoolId, actorId, action: "incident.view", entity: "incident", entityId: id });
  return toRow(data as Record<string, unknown>);
}

/**
 * The lead sends the calm notice to the parents of each chosen child marked affected or involved (never witnesses),
 * once per child. Each notice names only that family's child. Returns how many messages were queued.
 */
export async function sendIncidentNotices(db: Db, o: { schoolId: string; incidentId: string; studentIds: string[]; actorId: string }): Promise<number> {
  const [{ data: inc }, { data: settings }, { data: school }] = await Promise.all([
    db.from("incidents").select("id").eq("id", o.incidentId).eq("school_id", o.schoolId).maybeSingle(),
    db.from("safety_settings").select("incident_affected_template, incident_involved_template").eq("school_id", o.schoolId).maybeSingle(),
    db.from("schools").select("name").eq("id", o.schoolId).single(),
  ]);
  if (!inc || !settings || !school) return 0;
  const { data: people } = await db.from("incident_people").select("student_id, role, students(first_name)")
    .eq("incident_id", o.incidentId).in("student_id", o.studentIds).neq("role", "witness").is("notice_sent_at", null);
  let queued = 0;
  for (const p of people ?? []) {
    // Claim this child's notice first, so two presses can't send it twice.
    const { data: claimed } = await db.from("incident_people").update({ notice_sent_at: new Date().toISOString(), notice_sent_by: o.actorId })
      .eq("incident_id", o.incidentId).eq("student_id", p.student_id).is("notice_sent_at", null).select("student_id");
    if (!claimed?.length) continue;
    const first = (p.students as unknown as { first_name: string } | null)?.first_name ?? "your child";
    const template = (p.role === "affected" ? settings.incident_affected_template : settings.incident_involved_template) as string;
    const text = incidentNotice(template, first);
    const { data: links } = await db.from("student_guardians").select("guardians(id, phone)").eq("student_id", p.student_id);
    const rows = (links ?? []).flatMap((l) => {
      const g = l.guardians as unknown as { id: string; phone: string } | null;
      return g ? [{
        school_id: o.schoolId, student_id: p.student_id, guardian_id: g.id, phone: g.phone, type: p.role === "affected" ? "incident_affected" : "incident_involved",
        message: text, vars: { 1: school.name, 2: text }, dedupe_key: `incident:${o.incidentId}:${p.student_id}:${g.id}`,
      }] : [];
    });
    if (rows.length) {
      const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
      if (error) console.error("incident notice", error.code); else queued += rows.length;
    }
    await safetyAudit(db, { schoolId: o.schoolId, actorId: o.actorId, action: "incident.notice_sent", entity: "incident", entityId: o.incidentId });
  }
  return queued;
}

export async function closeIncident(db: Db, o: { schoolId: string; id: string; actorId: string; outcome: string }): Promise<boolean> {
  const { data } = await db.from("incidents").update({ status: "closed", outcome: o.outcome, closed_by: o.actorId, closed_at: new Date().toISOString() })
    .eq("id", o.id).eq("school_id", o.schoolId).eq("status", "open").select("id");
  if (!data?.length) return false;
  await safetyAudit(db, { schoolId: o.schoolId, actorId: o.actorId, action: "incident.closed", entity: "incident", entityId: o.id });
  return true;
}

/**
 * A parent replied CALL: mark every recent notice to them (last 7 days) as "please ring", and tell the leads.
 * Returns true when there was such a notice.
 */
export async function requestIncidentCall(db: Db, guardianIds: string[], now = new Date(), sendNow = true): Promise<boolean> {
  if (!guardianIds.length) return false;
  const { data: links } = await db.from("student_guardians").select("student_id").in("guardian_id", guardianIds);
  const kids = (links ?? []).map((l) => l.student_id as string);
  if (!kids.length) return false;
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const { data: rows } = await db.from("incident_people").update({ call_requested_at: now.toISOString() })
    .in("student_id", kids).gte("notice_sent_at", since).is("call_requested_at", null).select("incident_id, school_id");
  const { data: already } = rows?.length ? { data: [] } : await db.from("incident_people").select("incident_id").in("student_id", kids).gte("notice_sent_at", since).limit(1);
  for (const r of rows ?? []) {
    await safetyAudit(db, { schoolId: r.school_id as string, actorId: null, action: "incident.call_requested", entity: "incident", entityId: r.incident_id as string });
    const { data: school } = await db.from("schools").select("timezone").eq("id", r.school_id).single();
    await alertPeople(db, r.school_id as string, ["lead"], { time: friendlyTime(now, (school?.timezone as string) ?? "Africa/Lagos"), place: "WhatsApp", escalated: false, kind: "call", key: `incident-call:${r.incident_id}:${now.getTime()}`, sendNow });
  }
  return (rows ?? []).length > 0 || (already ?? []).length > 0;
}

/** One child's incidents and help requests, for spotting repeated targeting (audited). */
export async function childSafetyHistory(db: Db, schoolId: string, studentId: string, actorId: string) {
  const { data: st } = await db.from("students").select("id, first_name, last_name, classes(name)").eq("id", studentId).eq("school_id", schoolId).maybeSingle();
  if (!st) return null;
  await safetyAudit(db, { schoolId, actorId, action: "student.history", entity: "student", entityId: studentId });
  const [{ data: inc }, { data: help }] = await Promise.all([
    db.from("incident_people").select("role, incidents(id, type, place, happened_at, status)").eq("student_id", studentId).eq("school_id", schoolId),
    db.from("help_requests").select("id, created_at, word, status").eq("student_id", studentId).eq("school_id", schoolId).order("created_at", { ascending: false }),
  ]);
  return {
    child: `${st.first_name} ${st.last_name}`, className: (st.classes as unknown as { name: string } | null)?.name ?? null,
    incidents: (inc ?? []).flatMap((r) => {
      const i = r.incidents as unknown as { id: string; type: IncidentType; place: string; happened_at: string; status: string } | null;
      return i ? [{ id: i.id, type: i.type, place: i.place, at: i.happened_at, status: i.status, role: r.role as IncidentRole }] : [];
    }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    help: (help ?? []).map((h) => ({ id: h.id as string, at: h.created_at as string, word: (h.word as HelpWord | null) ?? null, status: h.status as string })),
  };
}
