/**
 * Early warning signs (child safety, phase 5) against a real Supabase project (throwaway school and logins, cleaned
 * up). The nightly job runs for a fixed Friday so the weeks are predictable. Numbers can't be real; nothing is sent.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/wellbeing.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `wellbeing-${Date.now()}`;
const pw = `Wb-${randomUUID()}A1`;
const RUN_AT = "2027-01-22T06:00:00+01:00"; // Friday morning: looks at Mon 18 – Thu 21 January
const WEEK = "2027-01-18";
const at = (d: string, hm: string) => new Date(`${d}T${hm}:00+01:00`).toISOString();
const ids: Record<string, string> = {};
const logins: string[] = [];
let db: SupabaseClient;
let wb: typeof import("@/lib/wellbeing-server");

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
/** Weekdays from `from` to `to` inclusive. */
function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10));
  return out;
}
const run = async () => {
  const { data, error } = await db.rpc("queue_wellbeing_flags", { p_now: RUN_AT, p_school: ids.school });
  if (error) throw new Error(error.message);
  return data as number;
};

describe.skipIf(!enabled)("early warning signs", () => {
  beforeAll(async () => {
    wb = await import("@/lib/wellbeing-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: tag, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "15:00" });
    for (const f of ["child_safety", "class_mode"]) await db.from("school_features").upsert({ school_id: ids.school, feature: f, enabled: true }, { onConflict: "school_id,feature" });
    await db.from("school_features").upsert({ school_id: ids.school, feature: "wallet", enabled: false }, { onConflict: "school_id,feature" });
    for (const who of ["teacher", "other", "lead"] as const) {
      const email = `${tag}-${who}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      ids[who] = data.user!.id;
      await db.from("users").insert({ id: data.user!.id, email, name: who, role: who === "lead" ? "school_admin" : "teacher", school_id: ids.school });
    }
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1", class_teacher_id: ids.teacher });
    for (const [k, first] of [["ada", "Ada"], ["tobi", "Tobi"], ["kemi", "Kemi"]] as const) {
      ids[k] = await ins("students", { school_id: ids.school, admission_no: `W-${k}`, first_name: first, last_name: "Obi", class_id: ids.jss1 });
    }
    // Four weeks of ordinary days for everyone, then this week: Ada late three times, in the sick bay three times, and
    // she used "I need to talk"; Kemi only used "I need to talk"; Tobi is as usual.
    const rows: Record<string, unknown>[] = [];
    for (const d of weekdays("2026-12-21", "2027-01-15")) for (const k of ["ada", "tobi", "kemi"]) rows.push({ school_id: ids.school, holder_type: "student", holder_id: ids[k], date: d, sign_in_at: at(d, "07:35") });
    for (const d of weekdays(WEEK, "2027-01-21")) {
      rows.push({ school_id: ids.school, holder_type: "student", holder_id: ids.ada, date: d, sign_in_at: at(d, d === WEEK ? "07:35" : "08:10") });
      for (const k of ["tobi", "kemi"]) rows.push({ school_id: ids.school, holder_type: "student", holder_id: ids[k], date: d, sign_in_at: at(d, "07:35") });
    }
    const { error } = await db.from("attendance").insert(rows);
    if (error) throw new Error(`attendance: ${error.message}`);
    for (const d of ["2027-01-19", "2027-01-20", "2027-01-21"]) {
      await db.from("sick_bay_visits").insert({ school_id: ids.school, student_id: ids.ada, class_id: ids.jss1, date: d, came_at: at(d, "11:00"), came_from: "nurse", left_at: at(d, "11:30"), outcome: "back_to_class" });
    }
    for (const k of ["ada", "kemi"]) await db.from("help_requests").insert({ school_id: ids.school, student_id: ids[k], class_id: ids.jss1, source: "class_reader", created_at: at("2027-01-19", "10:00") });
    await db.from("safety_people").insert({ school_id: ids.school, user_id: ids.lead, role: "lead", position: 1, phone: "+2340000000201" });
    await db.from("safety_settings").insert({ school_id: ids.school });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    if (ids.school) await db.from("schools").delete().eq("id", ids.school);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("two or more signs against the child's own last four weeks raise one flag", async () => {
    expect(await run()).toBe(1);
    const { data } = await db.from("wellbeing_flags").select("student_id, week, signs, class_id").eq("school_id", ids.school);
    expect(data).toEqual([{ student_id: ids.ada, week: WEEK, signs: ["late_absent", "out_of_class", "help"], class_id: ids.jss1 }]);
    expect(await run()).toBe(0); // nothing new
  });

  it("the class teacher gets the note only: no signs, no help button, and only their own class", async () => {
    const notes = await wb.teacherCheckins(db, ids.school!, ids.teacher!, ids.jss1!);
    expect(notes.map((n) => n.note)).toEqual(["Ada's pattern has changed this week. Worth a check-in."]);
    expect(JSON.stringify(notes)).not.toMatch(/help|late|sick|out_of_class|talk/i);
    expect(await wb.teacherCheckins(db, ids.school!, ids.other!, ids.jss1!)).toEqual([]);
  });

  it("the teacher answers; raising it tells the leads; nobody else can answer", async () => {
    const [n] = await wb.teacherCheckins(db, ids.school!, ids.teacher!, ids.jss1!);
    expect(await wb.answerCheckin(db, { schoolId: ids.school!, userId: ids.other!, id: n!.id, answer: "checked_fine", sendNow: false })).toBe(false);
    expect(await wb.answerCheckin(db, { schoolId: ids.school!, userId: ids.teacher!, id: n!.id, answer: "raised", sendNow: false })).toBe(true);
    expect(await wb.answerCheckin(db, { schoolId: ids.school!, userId: ids.teacher!, id: n!.id, answer: "checked_fine", sendNow: false })).toBe(false);
    const { data: alert } = await db.from("sms_logs").select("message").eq("school_id", ids.school).eq("type", "safety_alert").single();
    expect(alert!.message).toMatch(/A teacher raised a check-in with you \(.+, JSS1\)/);
    expect(alert!.message).not.toContain("Ada");
    const flags = await wb.listWellbeingFlags(db, ids.school!, ids.lead!);
    expect(flags[0]).toMatchObject({ child: "Ada Obi", signs: ["late_absent", "out_of_class", "help"], answer: "raised", answeredBy: "teacher" });
  });

  it("parents get nothing, the API shows nothing, and the school can switch it off", async () => {
    expect((await db.from("sms_logs").select("id").eq("school_id", ids.school).neq("type", "safety_alert")).data).toHaveLength(0);
    const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
    await c.auth.signInWithPassword({ email: `${tag}-teacher@example.com`, password: pw });
    expect((await c.from("wellbeing_flags").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    await db.from("wellbeing_flags").delete().eq("school_id", ids.school);
    await db.from("safety_settings").update({ wellbeing_enabled: false }).eq("school_id", ids.school);
    expect(await run()).toBe(0);
  });
});
