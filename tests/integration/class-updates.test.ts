/**
 * Class updates, phase 2a against a real Supabase project (throwaway school and logins, cleaned up): time out of class,
 * the office alert, the sick bay and the nurse login. Messages are only queued (the school's allowance is 0).
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/class-updates.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const hex = () => `04${Math.random().toString(16).slice(2, 14).toUpperCase().padEnd(12, "0")}`;
const UID = { ada: hex(), tobi: hex() };
const PHONE = `+234700007${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const DIRECTOR = `+234700006${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const tag = `cu-${Date.now()}`;
const pw = `Cu-${randomUUID()}A1`;
const ids: Record<string, string> = {};
const logins: string[] = [];
let db: SupabaseClient;
let srv: typeof import("@/lib/class-reader-server");
let bay: typeof import("@/lib/sick-bay-server");
let device: { id: string; classId: string | null; sharedRoom: boolean; school: { id: string; name: string; logo_url: null; timezone: string; resumption_time: string; closing_time: string } };
let n = 0;
const cid = () => `cu-${Date.now()}-${++n}`;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function login(email: string) {
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw error;
  return c;
}
const feature = (f: string, on: boolean) => db.from("school_features").upsert({ school_id: ids.school, feature: f, enabled: on }, { onConflict: "school_id,feature" });

describe.skipIf(!enabled)("class updates: out of class and the sick bay", () => {
  beforeAll(async () => {
    srv = await import("@/lib/class-reader-server");
    bay = await import("@/lib/sick-bay-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const name = `class-updates-test-${Date.now()}`;
    // Closing at 23:59 so the "end of the day" rule doesn't close today's outings while the test runs.
    ids.school = await ins("schools", { name, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "23:59" });
    await db.from("alert_settings").upsert({ school_id: ids.school, monthly_allowance: 0 }, { onConflict: "school_id" });
    for (const f of ["class_mode", "class_updates"]) await feature(f, true);
    await db.from("lesson_settings").upsert({ school_id: ids.school, director_phone: DIRECTOR });
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "C-1", first_name: "Ada", last_name: "Obi", class_id: ids.jss1 });
    ids.tobi = await ins("students", { school_id: ids.school, admission_no: "C-2", first_name: "Tobi", last_name: "Obi", class_id: ids.jss1 });
    ids.mum = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    await db.from("student_guardians").insert([ids.ada, ids.tobi].map((s) => ({ school_id: ids.school, student_id: s, guardian_id: ids.mum })));
    for (const who of ["ada", "tobi"] as const) await ins("cards", { school_id: ids.school, uid: UID[who], holder_type: "student", holder_id: ids[who] });
    ids.reader = await ins("devices", { school_id: ids.school, name: "JSS1 reader", token_hash: hashDeviceToken(generateDeviceToken()), class_id: ids.jss1 });
    device = { id: ids.reader, classId: ids.jss1, sharedRoom: false, school: { id: ids.school, name, logo_url: null, timezone: "Africa/Lagos", resumption_time: "07:45", closing_time: "23:59" } };
    for (const role of ["nurse", "teacher"] as const) {
      const email = `${tag}-${role}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      const { error } = await db.from("users").insert({ id: data.user!.id, email, name: role, role, school_id: ids.school });
      if (error) throw new Error(`users: ${error.message}`);
    }
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    if (ids.school) await db.from("schools").delete().eq("id", ids.school);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("a tap out starts the clock with the school's limit; a tap back in stops it", async () => {
    await db.from("alert_settings").update({ out_toilet_minutes: 7 }).eq("school_id", ids.school);
    const base = Date.now() - 40 * 60_000;
    const tap = (min: number, outReason?: "toilet") => srv.readerTap(db, device, { uid: UID.tobi, clientId: cid(), tappedAt: new Date(base + min * 60_000), offline: true, outReason });
    await tap(0);
    expect(await tap(5, "toilet")).toMatchObject({ action: "out" });
    const { data: open } = await db.from("class_outings").select("id, status, reason, limit_minutes").eq("student_id", ids.tobi).single();
    expect(open).toMatchObject({ status: "out", reason: "toilet", limit_minutes: 7 });
    expect(await tap(9)).toMatchObject({ action: "in" });
    const { data: back } = await db.from("class_outings").select("status, closed_by, back_tap_id").eq("id", open!.id).single();
    expect(back).toMatchObject({ status: "back", closed_by: "tap" });
    expect(back!.back_tap_id).not.toBeNull();
    const boot = await srv.readerBoot(db, { ...device, name: "JSS1 reader" });
    expect(boot!.limits).toMatchObject({ toilet: 7, library: 20, office: 20, other: 15 });
  });

  it("past the limit the teacher's screen is alerted; later the office (dashboard + director), once", async () => {
    const left = Date.now() - 2 * 60_000;
    await srv.readerTap(db, device, { uid: UID.ada, clientId: cid(), tappedAt: new Date(left - 5 * 60_000), offline: true });
    expect(await srv.readerTap(db, device, { uid: UID.ada, clientId: cid(), tappedAt: new Date(left), offline: true, outReason: "toilet" })).toMatchObject({ action: "out" });
    const { data: o } = await db.from("class_outings").select("id").eq("student_id", ids.ada).eq("status", "out").single();
    const check = async (minsAfter: number) => {
      const { data, error } = await db.rpc("check_outings", { p_now: new Date(left + minsAfter * 60_000).toISOString(), p_school: ids.school });
      if (error) throw new Error(error.message);
      return data as number;
    };
    expect(await check(6)).toBe(0);
    expect((await db.from("class_outings").select("teacher_alerted_at").eq("id", o!.id).single()).data!.teacher_alerted_at).toBeNull();
    expect(await check(8)).toBe(0); // limit 7: the teacher's screen, no message yet
    const t = (await db.from("class_outings").select("teacher_alerted_at, office_alerted_at").eq("id", o!.id).single()).data!;
    expect(t.teacher_alerted_at).not.toBeNull();
    expect(t.office_alerted_at).toBeNull();
    expect(await check(17)).toBe(1); // 7 + 10: the office
    expect(await check(18)).toBe(0); // once
    const { data: note } = await db.from("notifications").select("message, class_id").eq("school_id", ids.school).eq("kind", "out_of_class").single();
    expect(note!.class_id).toBe(ids.jss1);
    expect(note!.message).toMatch(/^Ada Obi \(JSS1\) left class for the toilet at .+ and isn't back after 17 minutes\.$/);
    const { data: sms } = await db.from("sms_logs").select("phone, vars").eq("school_id", ids.school).eq("type", "out_of_class").single();
    expect(sms!.phone).toBe(DIRECTOR);
    expect(sms!.vars).toMatchObject({ 2: "Ada Obi (JSS1)", 4: "17 minutes" });
    // The teacher's "with me" brings her back.
    expect(await srv.markStudent(db, device, ids.ada, "with_me")).toEqual({ ok: true });
    expect((await db.from("class_outings").select("status, closed_by").eq("id", o!.id).single()).data).toEqual({ status: "back", closed_by: "teacher" });
  });

  it("sick bay: a visit on the nurse's list, one calm message to parents, closed when back in class", async () => {
    const base = Date.now() - 3 * 60_000;
    expect(await srv.readerTap(db, device, { uid: UID.tobi, clientId: cid(), tappedAt: new Date(base), offline: true, outReason: "sick_bay" })).toMatchObject({ action: "out", reason: "sick_bay" });
    expect((await db.from("class_outings").select("id").eq("student_id", ids.tobi).eq("status", "out")).data).toHaveLength(0); // no timer
    const { data: v } = await db.from("sick_bay_visits").select("id, came_from, left_at, parent_told_at").eq("student_id", ids.tobi).single();
    expect(v).toMatchObject({ came_from: "tap", left_at: null });
    expect(v!.parent_told_at).not.toBeNull();
    const { data: msgs } = await db.from("sms_logs").select("phone, message, vars").eq("school_id", ids.school).eq("type", "sick_bay");
    expect(msgs).toHaveLength(1);
    expect(msgs![0]!.phone).toBe(PHONE);
    expect(msgs![0]!.message).toMatch(/^Tobi went to the sick bay at .+ and is being looked after\. class-updates-test-\d+ will contact you if needed\.$/);
    expect(await bay.tellParentsSickBay(db, ids.school, v!.id)).toBe(0); // once per visit
    expect(await bay.noteSickBayVisit(db, ids.school, v!.id, "Headache, rested 20 minutes", logins[0]!)).toBe(true);
    // Back in class with a tap: the visit ends.
    expect(await srv.readerTap(db, device, { uid: UID.tobi, clientId: cid(), tappedAt: new Date(base + 2 * 60_000), offline: true })).toMatchObject({ action: "in" });
    const { data: after } = await db.from("sick_bay_visits").select("outcome, note").eq("id", v!.id).single();
    expect(after).toEqual({ outcome: "back_to_class", note: "Headache, rested 20 minutes" });
  });

  it("without class updates the visit still goes on the list, but parents aren't messaged", async () => {
    await feature("class_updates", false);
    expect(await srv.markStudent(db, device, ids.tobi, "sick_bay")).toEqual({ ok: true });
    const { data: v } = await db.from("sick_bay_visits").select("id, came_from, parent_told_at").eq("student_id", ids.tobi).is("left_at", null).single();
    expect(v).toMatchObject({ came_from: "teacher", parent_told_at: null });
    expect((await db.from("sms_logs").select("id").eq("school_id", ids.school).eq("type", "sick_bay")).data).toHaveLength(1);
    expect(await bay.closeSickBayVisit(db, { schoolId: ids.school, visitId: v!.id, outcome: "home", note: "Fever, mum collecting" })).toBe(true);
    expect(await bay.closeSickBayVisit(db, { schoolId: ids.school, visitId: v!.id, outcome: "home" })).toBe(false);
    await feature("class_updates", true);
  });

  it("the nurse reads the sick bay visits only; a teacher of another class sees none; the public nothing", async () => {
    const nurse = await login(`${tag}-nurse@example.com`);
    expect((await nurse.from("sick_bay_visits").select("id").eq("school_id", ids.school)).data).toHaveLength(2);
    expect((await nurse.from("students").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await nurse.from("class_outings").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await nurse.from("class_taps").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await nurse.from("guardians").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    const { data: changed } = await nurse.from("sick_bay_visits").update({ note: "x" }).eq("school_id", ids.school).select();
    expect(changed ?? []).toEqual([]);
    const teacher = await login(`${tag}-teacher@example.com`); // not JSS1's class teacher
    expect((await teacher.from("sick_bay_visits").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("sick_bay_visits").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await anon.from("class_outings").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
  });

  it("signing out at the gate closes what's open", async () => {
    // Ada is back with her teacher ("with me" above), so this tap is a tap out.
    expect(await srv.readerTap(db, device, { uid: UID.ada, clientId: cid(), tappedAt: new Date(), offline: false, outReason: "toilet" })).toMatchObject({ action: "out" });
    const { data: o } = await db.from("class_outings").select("id, date").eq("student_id", ids.ada).eq("status", "out").single();
    await db.from("attendance").insert({ school_id: ids.school, holder_type: "student", holder_id: ids.ada, date: o!.date, sign_in_at: new Date(Date.now() - 3 * 3_600_000).toISOString(), sign_out_at: new Date().toISOString() });
    await db.rpc("check_outings", { p_now: new Date().toISOString(), p_school: ids.school });
    expect((await db.from("class_outings").select("status, closed_by").eq("id", o!.id).single()).data).toEqual({ status: "closed", closed_by: "gate" });
  });
});
