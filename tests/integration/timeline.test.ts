/**
 * Class updates, phase 3 against a real Supabase project (throwaway school, cleaned up): lesson notes from the class
 * reader, the day timeline, and the lessons line in the 4pm wrap-up. Messages are only queued (allowance 0).
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/timeline.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const PHONE = `+234700007${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const DAY = "2027-01-18"; // a Monday
const iso = (hm: string) => new Date(`${DAY}T${hm}:00+01:00`).toISOString();
const ids: Record<string, string> = {};
let db: SupabaseClient;
let n = 0;
const cid = () => `tl-${Date.now()}-${++n}`;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const feature = (f: string, on: boolean) => db.from("school_features").upsert({ school_id: ids.school, feature: f, enabled: on }, { onConflict: "school_id,feature" });

describe.skipIf(!enabled)("the day timeline and lesson notes", () => {
  let name = "";
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    name = `timeline-test-${Date.now()}`;
    ids.school = await ins("schools", { name, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "15:00" });
    await db.from("alert_settings").upsert({ school_id: ids.school, monthly_allowance: 0, wrapup_enabled: true, wrapup_time: "16:00" }, { onConflict: "school_id" });
    for (const f of ["class_mode", "class_updates", "wrapup"]) await feature(f, true);
    await feature("wallet", false);
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "T-1", first_name: "Ada", last_name: "Obi", class_id: ids.jss1 });
    ids.tobi = await ins("students", { school_id: ids.school, admission_no: "T-2", first_name: "Tobi", last_name: "Obi", class_id: ids.jss1 });
    ids.mum = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    await db.from("guardians").update({ wrapup: "daily" }).eq("id", ids.mum);
    await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids.ada, guardian_id: ids.mum });
    ids.teacher = await ins("staff", { school_id: ids.school, name: "Grace Ade" });
    ids.teacher2 = await ins("staff", { school_id: ids.school, name: "Femi Bello" });
    ids.maths = await ins("lessons", { school_id: ids.school, staff_id: ids.teacher, class_id: ids.jss1, class_name: "JSS1", subject_name: "Maths", date: DAY, started_at: iso("08:00"), ended_at: iso("08:40"), status: "closed" });
    ids.science = await ins("lessons", { school_id: ids.school, staff_id: ids.teacher2, class_id: ids.jss1, class_name: "JSS1", subject_name: "Science", date: DAY, started_at: iso("10:00"), ended_at: iso("10:40"), status: "closed" });
    await db.from("attendance").insert({ school_id: ids.school, holder_type: "student", holder_id: ids.ada, date: DAY, sign_in_at: iso("07:42"), sign_out_at: iso("15:10"), picked_up_by: "Ngozi Obi" });
    const tap = (student: string, lesson: string, hm: string) => ins("class_taps", { school_id: ids.school, class_id: ids.jss1, student_id: student, lesson_id: lesson, date: DAY, tapped_at: iso(hm), client_id: cid(), direction: "in", reason: null, source: "tap" });
    await tap(ids.ada!, ids.maths!, "08:02");
    await tap(ids.tobi!, ids.science!, "10:01"); // the reader was used for Science; Ada didn't tap
    await db.from("lesson_notes").insert({ lesson_id: ids.maths, school_id: ids.school, class_id: ids.jss1, staff_id: ids.teacher, date: DAY, body: "Fractions: 1/2 + 1/4" });
    await db.from("sick_bay_visits").insert({ school_id: ids.school, student_id: ids.ada, class_id: ids.jss1, date: DAY, came_at: iso("11:10"), came_from: "nurse", left_at: iso("11:40"), outcome: "back_to_class", note: "Headache, rested" });
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  });

  it("builds the day from what TapIn recorded", async () => {
    const { loadTimelines } = await import("@/lib/timeline-server");
    const [day] = await loadTimelines(db, ids.ada!, DAY, DAY, new Date(iso("16:00")));
    expect(day!.items.map((i) => i.title)).toEqual([
      "Arrived 7:42 AM",
      "Maths with Grace Ade, 8:00 AM: in class",
      "Science with Femi Bello, 10:00 AM: missed",
      "Sick bay 11:10 AM–11:40 AM, back to class",
      "Picked up by Ngozi Obi 3:10 PM",
    ]);
    expect(day!.items[1]!.lines).toEqual(["Teacher's note: Fractions: 1/2 + 1/4"]);
    expect(day!.items[3]!.lines).toEqual(["Nurse's note: Headache, rested"]);
    // Only Ada's own day: nothing about Tobi.
    expect(JSON.stringify(day)).not.toContain("Tobi");
  });

  it("the 4pm wrap-up gains the lessons line and a link to the full day", async () => {
    const { data: text } = await db.rpc("day_class_text", { p_student: ids.ada, p_class: ids.jss1, p_date: DAY, p_tz: "Africa/Lagos" });
    expect(text).toBe("Lessons: 1 of 2 (missed Science); sick bay at 11:10 AM");
    const { error } = await db.rpc("queue_wrapups", { p_now: iso("16:05"), p_school: ids.school });
    expect(error).toBeNull();
    const { data: msg } = await db.from("sms_logs").select("message, vars").eq("school_id", ids.school).eq("type", "wrapup").single();
    expect(msg!.message).toMatch(/^Ada at timeline-test-\d+ today: arrived 7:42 AM, picked up by Ngozi Obi at 3:10 PM\. Lessons: 1 of 2 \(missed Science\); sick bay at 11:10 AM\. Full day: https:\/\/\S+\/parent$/);
    expect(String(msg!.vars[3])).not.toContain("\n");
  });

  it("without class updates the wrap-up is as before", async () => {
    await db.from("sms_logs").delete().eq("school_id", ids.school).eq("type", "wrapup");
    await feature("class_updates", false);
    await db.rpc("queue_wrapups", { p_now: iso("16:05"), p_school: ids.school });
    const { data: msg } = await db.from("sms_logs").select("message").eq("school_id", ids.school).eq("type", "wrapup").single();
    expect(msg!.message).toMatch(/^Ada at timeline-test-\d+ today: arrived 7:42 AM, picked up by Ngozi Obi at 3:10 PM\.$/);
    await feature("class_updates", true);
  });

  it("the teacher's note is saved when the lesson ends on the reader, and follows the school's setting", async () => {
    const srv = await import("@/lib/class-reader-server");
    ids.reader = await ins("devices", { school_id: ids.school, name: "JSS1 reader", token_hash: hashDeviceToken(generateDeviceToken()), class_id: ids.jss1 });
    const device = { id: ids.reader, classId: ids.jss1!, sharedRoom: false, classroomId: null, boardChannel: null, school: { id: ids.school!, name, logo_url: null, timezone: "Africa/Lagos", resumption_time: "07:45", closing_time: "15:00" } };
    ids.english = await ins("subjects", { school_id: ids.school, name: "English" });
    expect(await srv.lessonNotesMode(db, ids.school!)).toBe("optional");
    const started = await srv.startReaderLesson(db, device, ids.teacher!, ids.english!);
    if (!started.ok) throw new Error(started.error);
    expect(await srv.endReaderLesson(db, device, ids.teacher!, "  Today we read   chapter 3. ")).toBe(true);
    const { data: note } = await db.from("lesson_notes").select("body, class_id, staff_id").eq("lesson_id", started.lesson.id).single();
    expect(note).toEqual({ body: "Today we read chapter 3.", class_id: ids.jss1, staff_id: ids.teacher });
    // Notes off: nothing saved.
    await db.from("alert_settings").update({ lesson_notes: "off" }).eq("school_id", ids.school);
    expect(await srv.lessonNotesMode(db, ids.school!)).toBe("off");
    const again = await srv.startReaderLesson(db, device, ids.teacher!, ids.english!);
    if (!again.ok) throw new Error(again.error);
    await srv.endReaderLesson(db, device, ids.teacher!, "Should not be kept");
    expect((await db.from("lesson_notes").select("lesson_id").eq("lesson_id", again.lesson.id)).data).toHaveLength(0);
    // Without class updates there are no notes at all.
    await db.from("alert_settings").update({ lesson_notes: "required" }).eq("school_id", ids.school);
    await feature("class_updates", false);
    expect(await srv.lessonNotesMode(db, ids.school!)).toBe("off");
    await feature("class_updates", true);
    expect(await srv.lessonNotesMode(db, ids.school!)).toBe("required");
  });

  it("parents and the public can't read lesson notes directly", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("lesson_notes").select("lesson_id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
  });
});
