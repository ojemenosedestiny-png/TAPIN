/**
 * Child safety, phase 4b against a real Supabase project (throwaway school and logins, cleaned up): incident
 * reports, the parents' notices, CALL, and a child's history. Every phone number here can't be real, and the
 * school's allowance is 0, so nothing goes out.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/incidents.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `incident-${Date.now()}`;
const pw = `In-${randomUUID()}A1`;
const NOT_REAL = (n: number) => `+23400000001${String(n).padStart(2, "0")}`;
const ids: Record<string, string> = {};
const logins: string[] = [];
const READER = generateDeviceToken();
let db: SupabaseClient;
let inc: typeof import("@/lib/incidents-server");

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function login(who: string) {
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email: `${tag}-${who}@example.com`, password: pw });
  if (error) throw error;
  return c;
}

describe.skipIf(!enabled)("child safety: incidents", () => {
  beforeAll(async () => {
    inc = await import("@/lib/incidents-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: tag, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "15:00" });
    ids.other = await ins("schools", { name: `${tag}-other` });
    await db.from("alert_settings").upsert({ school_id: ids.school, monthly_allowance: 0 }, { onConflict: "school_id" });
    for (const f of ["child_safety", "class_mode"]) await db.from("school_features").upsert({ school_id: ids.school, feature: f, enabled: true }, { onConflict: "school_id,feature" });
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    let n = 0;
    for (const [k, first] of [["ada", "Ada"], ["tobi", "Tobi"], ["kemi", "Kemi"]] as const) {
      ids[k] = await ins("students", { school_id: ids.school, admission_no: `I-${k}`, first_name: first, last_name: "Obi", class_id: ids.jss1 });
      ids[`${k}_parent`] = await ins("guardians", { school_id: ids.school, name: `${first}'s parent`, phone: NOT_REAL(++n) });
      await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids[k], guardian_id: ids[`${k}_parent`] });
    }
    ids.stranger = await ins("students", { school_id: ids.other, admission_no: "X-1", first_name: "Zed", last_name: "Out" });
    ids.reader = await ins("devices", { school_id: ids.school, name: "JSS1 reader", token_hash: hashDeviceToken(READER), class_id: ids.jss1 });
    for (const [who, role] of [["lead", "school_admin"], ["lead2", "teacher"], ["principal", "school_admin"], ["admin", "school_admin"], ["teacher", "teacher"]] as const) {
      const email = `${tag}-${who}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      ids[who] = data.user!.id;
      await db.from("users").insert({ id: data.user!.id, email, name: who, role, school_id: ids.school });
    }
    await db.from("safety_people").insert([
      { school_id: ids.school, user_id: ids.principal, role: "principal", position: 1, phone: NOT_REAL(10) },
      { school_id: ids.school, user_id: ids.lead, role: "lead", position: 1, phone: NOT_REAL(11) },
      { school_id: ids.school, user_id: ids.lead2, role: "lead", position: 2, phone: NOT_REAL(12) },
    ]);
    await db.from("safety_settings").insert({ school_id: ids.school });
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    for (const id of [ids.school, ids.other]) if (id) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("a teacher's report goes to the leads, with no details in the message", async () => {
    const bad = await inc.reportIncident(db, { schoolId: ids.school!, type: "fight", place: "Playground", happenedAt: new Date(), note: null, people: [{ studentId: ids.stranger!, role: "affected" }], source: "dashboard", reportedByUser: ids.teacher, sendNow: false });
    expect(bad.ok).toBe(false);
    const r = await inc.reportIncident(db, {
      schoolId: ids.school!, type: "name_calling", place: "Playground", happenedAt: new Date(), note: "Tobi called Ada names at break; Kemi saw it.",
      people: [{ studentId: ids.ada!, role: "affected" }, { studentId: ids.tobi!, role: "involved" }, { studentId: ids.kemi!, role: "witness" }],
      source: "dashboard", reportedByUser: ids.teacher, sendNow: false,
    });
    if (!r.ok) throw new Error(r.error);
    ids.incident = r.id;
    const { data: msgs } = await db.from("sms_logs").select("phone, message").eq("school_id", ids.school).eq("type", "safety_alert");
    expect(msgs!.map((m) => m.phone).sort()).toEqual([NOT_REAL(11), NOT_REAL(12)]);
    for (const m of msgs!) {
      expect(m.message).toMatch(/An incident was reported \(.+, Playground\)/);
      expect(m.message).not.toMatch(/Ada|Tobi|Kemi|names/);
    }
  });

  it("notices: affected and involved parents get their own message naming only their child; witnesses none; once", async () => {
    const sent = await inc.sendIncidentNotices(db, { schoolId: ids.school!, incidentId: ids.incident!, studentIds: [ids.ada!, ids.tobi!, ids.kemi!], actorId: ids.lead! });
    expect(sent).toBe(2);
    expect(await inc.sendIncidentNotices(db, { schoolId: ids.school!, incidentId: ids.incident!, studentIds: [ids.ada!, ids.tobi!], actorId: ids.lead! })).toBe(0);
    const { data: rows } = await db.from("sms_logs").select("phone, type, message").eq("school_id", ids.school).in("type", ["incident_affected", "incident_involved"]).order("type");
    expect(rows).toEqual([
      { phone: NOT_REAL(1), type: "incident_affected", message: "There was an incident involving Ada at school today. Please contact the school office, or reply CALL and we'll ring you." },
      { phone: NOT_REAL(2), type: "incident_involved", message: "We'd like to talk with you about something that happened at school today involving Tobi. Please contact the school office, or reply CALL and we'll ring you." },
    ]);
    for (const r of rows!) expect(r.message.toLowerCase()).not.toContain("bully");
    const { data: people } = await db.from("incident_people").select("student_id, notice_sent_at").eq("incident_id", ids.incident);
    expect(people!.find((p) => p.student_id === ids.kemi)!.notice_sent_at).toBeNull();
  });

  it("a parent replying CALL is marked for a call and the leads are told; others aren't", async () => {
    expect(await inc.requestIncidentCall(db, [ids.kemi_parent!], new Date(), false)).toBe(false);
    expect(await inc.requestIncidentCall(db, [ids.ada_parent!], new Date(), false)).toBe(true);
    const { data: p } = await db.from("incident_people").select("call_requested_at").eq("incident_id", ids.incident).eq("student_id", ids.ada).single();
    expect(p!.call_requested_at).not.toBeNull();
    const { data: alerts } = await db.from("sms_logs").select("message").eq("school_id", ids.school).eq("type", "safety_alert").like("message", "%asked to be rung%");
    expect(alerts).toHaveLength(2);
    // Asking again is still answered kindly.
    expect(await inc.requestIncidentCall(db, [ids.ada_parent!], new Date(), false)).toBe(true);
  });

  it("the lead sees it, closes it, and sees the child's history; all audited", async () => {
    const rows = await inc.listIncidents(db, ids.school!, ids.lead!);
    expect(rows[0]).toMatchObject({ type: "name_calling", reporter: "teacher", status: "open" });
    expect(rows[0]!.people.map((p) => [p.first, p.role])).toEqual([["Ada", "affected"], ["Tobi", "involved"], ["Kemi", "witness"]]);
    expect(await inc.closeIncident(db, { schoolId: ids.school!, id: ids.incident!, actorId: ids.lead!, outcome: "Talked with both; Tobi apologised; class teacher watching." })).toBe(true);
    const h = await inc.childSafetyHistory(db, ids.school!, ids.ada!, ids.lead!);
    expect(h!.incidents).toEqual([expect.objectContaining({ type: "name_calling", role: "affected", status: "closed" })]);
    const { data: audit } = await db.from("safety_audit").select("action").eq("school_id", ids.school).order("id");
    expect(audit!.map((a) => a.action)).toEqual([
      "incident.reported", "incident.notice_sent", "incident.notice_sent", "incident.call_requested", "incident.list", "incident.closed", "student.history",
    ]);
  });

  it("nobody reads incidents through the API, and other admins don't see the notices in the log", async () => {
    for (const who of ["lead", "principal", "admin", "teacher"]) {
      const c = await login(who);
      expect((await c.from("incidents").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
      expect((await c.from("incident_people").select("student_id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    }
    const admin = await login("admin");
    expect((await admin.from("sms_logs").select("type").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    const lead = await login("lead");
    expect(((await lead.from("sms_logs").select("type").eq("school_id", ids.school)).data ?? []).length).toBeGreaterThan(0);
  });

  it("the class reader needs the teacher's fresh card tap", async () => {
    const { POST } = await import("@/app/api/reader/incident/route");
    const res = await POST(new NextRequest("http://localhost/api/reader/incident", {
      method: "POST", headers: { authorization: `Bearer ${READER}`, "content-type": "application/json" },
      body: JSON.stringify({ token: "not-a-token", type: "fight", place: "JSS1", people: [{ student_id: ids.ada, role: "affected" }] }),
    }));
    expect(res.status).toBe(409);
  });
});
