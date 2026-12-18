/**
 * Lesson updates to parents (class updates, phase 2b) against a real Supabase project (throwaway school, cleaned up).
 * Messages are only queued (the school's allowance is 0). The queue runs for a fixed Monday so times are predictable.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/class-lesson-updates.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const phone = () => `+234700007${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const DAY = "2027-01-18"; // a Monday
const at = (hm: string) => new Date(`${DAY}T${hm}:00+01:00`);
const iso = (hm: string) => at(hm).toISOString();
const ids: Record<string, string> = {};
let db: SupabaseClient;
let srv: typeof import("@/lib/class-updates-server");
let n = 0;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function tap(student: string, hm: string, lesson: string | null, o: { direction?: "in" | "out"; reason?: string | null } = {}) {
  return ins("class_taps", {
    school_id: ids.school, class_id: ids.jss1, student_id: student, lesson_id: lesson, date: DAY, tapped_at: iso(hm),
    client_id: `clu-${Date.now()}-${++n}`, direction: o.direction ?? "in", reason: o.reason ?? null, source: "tap",
  });
}
const messages = async () => {
  const { data } = await db.from("sms_logs").select("phone, message, type, vars").eq("school_id", ids.school).eq("type", "class_update").order("created_at");
  return data ?? [];
};
const run = (hm: string) => srv.queueClassUpdates(db, at(hm), ids.school);

describe.skipIf(!enabled)("lesson updates to parents", () => {
  beforeAll(async () => {
    srv = await import("@/lib/class-updates-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `lesson-updates-test-${Date.now()}`, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "15:00" });
    await db.from("alert_settings").upsert({ school_id: ids.school, monthly_allowance: 0 }, { onConflict: "school_id" });
    for (const feature of ["class_mode", "class_updates"]) await db.from("school_features").upsert({ school_id: ids.school, feature, enabled: true }, { onConflict: "school_id,feature" });
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    for (const [k, first] of [["ada", "Ada"], ["tobi", "Tobi"], ["kemi", "Kemi"], ["bola", "Bola"]] as const) {
      ids[k] = await ins("students", { school_id: ids.school, admission_no: `L-${k}`, first_name: first, last_name: "Obi", class_id: ids.jss1 });
      await db.from("attendance").insert({ school_id: ids.school, holder_type: "student", holder_id: ids[k], date: DAY, sign_in_at: iso("07:40") });
    }
    for (const k of ["mum", "dad", "aunt"]) ids[k] = await ins("guardians", { school_id: ids.school, name: k, phone: phone() });
    await db.from("student_guardians").insert([
      { school_id: ids.school, student_id: ids.ada, guardian_id: ids.mum }, { school_id: ids.school, student_id: ids.tobi, guardian_id: ids.mum },
      { school_id: ids.school, student_id: ids.kemi, guardian_id: ids.dad }, { school_id: ids.school, student_id: ids.bola, guardian_id: ids.aunt },
    ]);
    ids.teacher = await ins("staff", { school_id: ids.school, name: "Grace Ade" });
    ids.maths = await ins("lessons", { school_id: ids.school, staff_id: ids.teacher, class_id: ids.jss1, class_name: "JSS1", subject_name: "Maths", date: DAY, started_at: iso("09:00"), ended_at: iso("09:40"), status: "closed" });
    ids.english = await ins("lessons", { school_id: ids.school, staff_id: ids.teacher, class_id: ids.jss1, class_name: "JSS1", subject_name: "English", date: DAY, started_at: iso("10:00"), status: "open" });
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  });

  it("only a parent's own child can be set", async () => {
    const pair = (g: string, s: string) => ({ guardianId: ids[g]!, studentId: ids[s]!, schoolId: ids.school! });
    expect(await srv.setClassUpdates(db, [pair("mum", "kemi")], "every_lesson", "portal")).toBe(false);
    expect(await srv.setClassUpdates(db, [pair("mum", "ada")], "every_lesson", "portal")).toBe(true);
    expect(await srv.setClassUpdates(db, [pair("mum", "tobi")], "first_lesson", "whatsapp")).toBe(true);
    expect(await srv.setClassUpdates(db, [pair("dad", "kemi")], "exceptions", "portal")).toBe(true);
    expect(await srv.setClassUpdates(db, [pair("aunt", "bola")], "off", "portal")).toBe(true);
    const modes = await srv.classUpdateModes(db, [ids.mum!]);
    expect(Object.fromEntries(modes)).toEqual({ [ids.ada!]: "every_lesson", [ids.tobi!]: "first_lesson" });
  });

  it("first lesson, every lesson (grouped) and exceptions, each as chosen", async () => {
    await tap(ids.ada!, "09:02", ids.maths!);
    await tap(ids.tobi!, "09:05", ids.maths!);
    await tap(ids.ada!, "10:03", ids.english!);
    await tap(ids.bola!, "09:03", ids.maths!); // off: nothing for Bola's aunt
    // Kemi was in school but never tapped into Maths, then was out of English too long.
    const out = await tap(ids.kemi!, "10:05", ids.english!, { direction: "out", reason: "toilet" });
    await ins("class_outings", { school_id: ids.school, student_id: ids.kemi, class_id: ids.jss1, lesson_id: ids.english, out_tap_id: Number(out), reason: "toilet", date: DAY, left_at: iso("10:05"), limit_minutes: 10, office_alerted_at: iso("10:25") });

    expect(await run("10:30")).toBe(4);
    const m = await messages();
    const text = m.map((x) => x.message);
    expect(text).toContain("Tobi is in Maths, 9:05 AM.");
    expect(text).toContain("Ada's lessons: Maths (9:02 AM), English (10:03 AM).");
    expect(text).toContain("Kemi was in school but didn't tap in for Maths at 9:00 AM.");
    expect(text.some((t) => /^Kemi left class at 10:05 AM \(toilet\) and was out longer than usual\. lesson-updates-test-\d+ has been told and is checking\.$/.test(t))).toBe(true);
    expect(text.join(" ")).not.toContain("Bola");
    for (const x of m) expect(String(x.vars[2]).includes("\n")).toBe(false);
    // Messages never name another child.
    for (const x of m) expect(["Ada", "Tobi", "Kemi"].filter((k) => x.message.includes(k))).toHaveLength(1);
  });

  it("nothing twice; every lesson waits for the interval, then sends only what's new", async () => {
    expect(await run("10:35")).toBe(0);
    ids.teacher2 = await ins("staff", { school_id: ids.school, name: "Femi Bello" }); // a teacher has one open lesson
    await db.from("lessons").update({ status: "closed", ended_at: iso("10:45") }).eq("id", ids.english);
    ids.science = await ins("lessons", { school_id: ids.school, staff_id: ids.teacher2, class_id: ids.jss1, class_name: "JSS1", subject_name: "Science", date: DAY, started_at: iso("11:00"), status: "open" });
    await tap(ids.ada!, "11:04", ids.science!);
    expect(await run("11:20")).toBe(0); // within 60 minutes of the last one
    expect(await run("11:31")).toBe(1);
    expect((await messages()).at(-1)!.message).toBe("Ada's lessons: Science (11:04 AM).");
  });

  it("follows the school's switch and hours", async () => {
    await db.from("class_update_prefs").update({ last_sent_at: null }).eq("guardian_id", ids.mum);
    await tap(ids.ada!, "12:10", null);
    expect(await run("20:00")).toBe(0); // long after closing
    await db.from("school_features").update({ enabled: false }).eq("school_id", ids.school).eq("feature", "class_updates");
    expect(await run("12:30")).toBe(0);
  });

  it("parents and the public can't read the choices", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("class_update_prefs").select("guardian_id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
  });
});
