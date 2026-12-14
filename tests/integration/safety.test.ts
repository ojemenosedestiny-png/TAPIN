/**
 * Child safety, phase 4a against a real Supabase project (throwaway school and logins, cleaned up). Safety alerts
 * skip the SMS allowance, so the safety people here have numbers that can't be real (+23400000000xx), and nothing is
 * sent from the test itself.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/safety.test.ts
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

const tag = `safety-${Date.now()}`;
const pw = `Sf-${randomUUID()}A1`;
const NOT_REAL = (n: number) => `+23400000000${String(n).padStart(2, "0")}`;
const ids: Record<string, string> = {};
const logins: string[] = [];
const READER = generateDeviceToken();
let db: SupabaseClient;
let srv: typeof import("@/lib/safety-server");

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
const feature = (f: string, on: boolean) => db.from("school_features").upsert({ school_id: ids.school, feature: f, enabled: on }, { onConflict: "school_id,feature" });
const help = (o: Partial<Parameters<typeof srv.createHelpRequest>[1]> = {}) => srv.createHelpRequest(db, {
  schoolId: ids.school!, studentId: ids.ada!, classId: ids.jss1!, deviceId: ids.reader!, deviceName: "JSS1 reader", source: "class_reader",
  word: null, clientId: `help-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, tz: "Africa/Lagos", sendNow: false, ...o,
});

describe.skipIf(!enabled)("child safety: help requests", () => {
  beforeAll(async () => {
    srv = await import("@/lib/safety-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: tag, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "15:00" });
    for (const f of ["child_safety", "class_mode"]) await feature(f, true);
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "S-1", first_name: "Ada", last_name: "Obi", class_id: ids.jss1 });
    ids.reader = await ins("devices", { school_id: ids.school, name: "JSS1 reader", token_hash: hashDeviceToken(READER), class_id: ids.jss1 });
    for (const [who, role] of [["principal", "school_admin"], ["lead1", "school_admin"], ["lead2", "teacher"], ["admin", "school_admin"], ["teacher", "teacher"]] as const) {
      const email = `${tag}-${who}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      ids[who] = data.user!.id;
      const { error } = await db.from("users").insert({ id: data.user!.id, email, name: who, role, school_id: ids.school });
      if (error) throw new Error(`users: ${error.message}`);
    }
    const { error } = await db.from("safety_people").insert([
      { school_id: ids.school, user_id: ids.principal, role: "principal", position: 1, phone: NOT_REAL(1) },
      { school_id: ids.school, user_id: ids.lead1, role: "lead", position: 1, phone: NOT_REAL(2) },
      { school_id: ids.school, user_id: ids.lead2, role: "lead", position: 2, phone: NOT_REAL(3) },
    ]);
    if (error) throw new Error(`safety_people: ${error.message}`);
    await db.from("safety_settings").insert({ school_id: ids.school, open_within_minutes: 30 });
    // An ordinary message, to show the non-safety log is still visible to admins.
    await db.from("sms_logs").insert({ school_id: ids.school, phone: NOT_REAL(9), type: "arrival", message: "ordinary", dedupe_key: `${tag}-ordinary`, status: "skipped" });
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    if (ids.school) await db.from("schools").delete().eq("id", ids.school);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("only logins at the school can be safety people, and only one principal", async () => {
    const other = await db.from("safety_people").insert({ school_id: ids.school, user_id: ids.teacher, role: "principal", position: 1, phone: NOT_REAL(4) });
    expect(other.error).not.toBeNull();
    expect(await srv.safetyRoleOf(db, ids.school!, ids.lead2!)).toBe("lead");
    expect(await srv.safetyRoleOf(db, ids.school!, ids.admin!)).toBeNull();
  });

  it("a help request reaches the leads at once, with no name or word in the message", async () => {
    const clientId = `help-${Date.now()}-first`;
    expect(await help({ clientId })).toBe(true);
    const { data: req } = await db.from("help_requests").select("id, status, word").eq("client_id", clientId).single();
    expect(req).toMatchObject({ status: "new", word: null });
    // The child adds a word to the same request.
    expect(await help({ clientId, word: "scared" })).toBe(true);
    expect((await db.from("help_requests").select("word").eq("id", req!.id).single()).data!.word).toBe("scared");
    expect((await db.from("help_requests").select("id").eq("school_id", ids.school)).data).toHaveLength(1);
    const { data: msgs } = await db.from("sms_logs").select("phone, message, vars").eq("school_id", ids.school).eq("type", "safety_alert");
    expect(msgs!.map((m) => m.phone).sort()).toEqual([NOT_REAL(2), NOT_REAL(3)]);
    for (const m of msgs!) {
      expect(m.message).toMatch(/^TapIn Safety, safety-\d+: A child asked for help \(.+, JSS1 reader\)\. Please open the Safety page now: https:\/\/\S+\/safety$/);
      expect(m.message).not.toMatch(/Ada|Obi|scared/i);
    }
    const { data: audit } = await db.from("safety_audit").select("action, actor_id").eq("school_id", ids.school);
    expect(audit).toEqual([{ action: "help.created", actor_id: null }]);
    ids.req = req!.id;
  });

  it("not opened in time → the principal, once", async () => {
    const soon = new Date(Date.now() + 10 * 60_000);
    expect(await srv.escalateHelpRequests(db, soon, ids.school, false)).toBe(0);
    const later = new Date(Date.now() + 31 * 60_000);
    expect(await srv.escalateHelpRequests(db, later, ids.school, false)).toBe(1);
    expect(await srv.escalateHelpRequests(db, later, ids.school, false)).toBe(0);
    const { data: p } = await db.from("sms_logs").select("phone, message").eq("school_id", ids.school).eq("type", "safety_alert").eq("phone", NOT_REAL(1)).single();
    expect(p!.message).toMatch(/A help request hasn't been opened yet/);
  });

  it("opening, listing and closing are all in the audit; closing needs the parents decision", async () => {
    const rows = await srv.listHelpRequests(db, ids.school!, ids.lead1!);
    expect(rows[0]).toMatchObject({ child: "Ada Obi", className: "JSS1", word: "scared", status: "new" });
    const opened = await srv.openHelpRequest(db, ids.school!, ids.req!, ids.lead1!);
    expect(opened).toMatchObject({ status: "open", openedBy: "lead1" });
    // The database refuses a close without the decision.
    const bad = await db.from("help_requests").update({ status: "closed", closed_at: new Date().toISOString(), outcome: "x x" }).eq("id", ids.req);
    expect(bad.error?.code).toBe("23514");
    expect(await srv.closeHelpRequest(db, { schoolId: ids.school!, id: ids.req!, actorId: ids.lead1!, outcome: "Talked with Ada; a friendship problem, sorted with the class teacher.", parentTold: false, parentToldBy: null, reason: "Ada asked us not to, and there is no risk at home." })).toBe(true);
    expect(await srv.closeHelpRequest(db, { schoolId: ids.school!, id: ids.req!, actorId: ids.lead1!, outcome: "again", parentTold: true, parentToldBy: "x", reason: "again" })).toBe(false);
    const { data: audit } = await db.from("safety_audit").select("action").eq("school_id", ids.school).order("id");
    expect(audit!.map((a) => a.action)).toEqual(["help.created", "help.escalated", "help.list", "help.view", "help.closed_parent_not_told"]);
  });

  it("the audit can't be changed or deleted, even by the server", async () => {
    const up = await db.from("safety_audit").update({ action: "help.changed" }).eq("school_id", ids.school);
    expect(up.error).not.toBeNull();
    const del = await db.from("safety_audit").delete().eq("school_id", ids.school);
    expect(del.error).not.toBeNull();
    expect((await db.from("safety_audit").select("id").eq("school_id", ids.school)).data).toHaveLength(5);
  });

  it("nobody reads help requests through the API; safety messages are hidden from other admins", async () => {
    for (const who of ["lead1", "principal", "admin", "teacher"]) {
      const c = await login(who);
      expect((await c.from("help_requests").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
      expect((await c.from("safety_audit").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    }
    const admin = await login("admin");
    const { data: adminLog } = await admin.from("sms_logs").select("type").eq("school_id", ids.school);
    expect(adminLog!.map((r) => r.type)).toEqual(["arrival"]);
    const lead = await login("lead1"); // a school admin who is also a safety lead
    const { data: leadLog } = await lead.from("sms_logs").select("type").eq("school_id", ids.school);
    expect(leadLog!.filter((r) => r.type === "safety_alert")).toHaveLength(3);
  });

  it("the reader only accepts a request straight after the child's own tap; off means off", async () => {
    const req = (bodyObj: unknown) => new NextRequest("http://localhost/api/reader/help", { method: "POST", headers: { authorization: `Bearer ${READER}`, "content-type": "application/json" }, body: JSON.stringify(bodyObj) });
    const { POST } = await import("@/app/api/reader/help/route");
    const res = await POST(req({ student_id: ids.ada, word: null, client_id: `nohelp-${Date.now()}` }));
    expect(res.status).toBe(200);
    expect((await db.from("help_requests").select("id").eq("school_id", ids.school)).data).toHaveLength(1); // no tap: nothing new
    await feature("child_safety", false);
    expect(await help()).toBe(false);
    expect(await srv.safetyRoleOf(db, ids.school!, ids.lead1!)).toBeNull();
  });
});
