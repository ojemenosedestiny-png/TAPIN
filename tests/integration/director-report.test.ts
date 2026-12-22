/**
 * The Director's report and the briefing's teaching line against the real database: a fixed past week (14–18 Dec
 * 2026) in two throwaway schools, deleted after. Reads only; the briefing is built, never sent.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/director-report.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!service;
const tag = `director-test-${Date.now()}`;
const TZ = "Africa/Lagos";

let db: SupabaseClient;
let rep: typeof import("@/lib/director-report-server");
const ids: Record<string, string> = {};

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const lesson = (school: string, o: Record<string, unknown>) => ins("lessons", {
  school_id: school, class_name: "JSS1", subject_name: "Maths", date: "2026-12-14",
  started_at: "2026-12-14T07:00:00Z", ended_at: "2026-12-14T07:40:00Z", status: "closed", ...o,
});

describe.skipIf(!enabled)("the Director's report", () => {
  beforeAll(async () => {
    rep = await import("@/lib/director-report-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "premium", timezone: TZ });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium", timezone: TZ });
    ids.jss1 = await ins("classes", { school_id: ids.A, name: "JSS1" });
    ids.maths = await ins("subjects", { school_id: ids.A, name: "Maths" });
    ids.ada = await ins("staff", { school_id: ids.A, name: "Ada Teacher" });
    ids.bayo = await ins("staff", { school_id: ids.A, name: "Bayo Teacher" });
    // Monday: two Maths periods, Ada teaches the first; Bayo misses the second.
    const p1 = await ins("periods", { school_id: ids.A, day: 1, name: "Period 1", starts_at: "08:00", ends_at: "08:40" });
    const p2 = await ins("periods", { school_id: ids.A, day: 1, name: "Period 2", starts_at: "08:40", ends_at: "09:20" });
    ids.s1 = await ins("timetable_slots", { school_id: ids.A, week_start: "2026-12-14", period_id: p1, class_id: ids.jss1, subject_id: ids.maths, staff_id: ids.ada });
    ids.s2 = await ins("timetable_slots", { school_id: ids.A, week_start: "2026-12-14", period_id: p2, class_id: ids.jss1, subject_id: ids.maths, staff_id: ids.bayo });
    await ins("missed_lessons", { school_id: ids.A, slot_id: ids.s2, date: "2026-12-14", class_id: ids.jss1, subject_id: ids.maths, staff_id: ids.bayo, class_name: "JSS1", subject_name: "Maths", period_name: "Period 2", starts_at: "2026-12-14T07:40:00Z" });
    // A term in its third week on Friday 18 Dec; the scheme reached week 1 only.
    const term = await ins("academic_terms", { school_id: ids.A, name: "First term", starts_on: "2026-11-30", ends_on: "2027-02-26" });
    ids.scheme = await ins("schemes", { school_id: ids.A, term_id: term, class_id: ids.jss1, subject_id: ids.maths });
    const w: string[] = [];
    for (const n of [1, 2, 3, 4]) w.push(await ins("scheme_weeks", { school_id: ids.A, scheme_id: ids.scheme, week_no: n, topic: `Topic ${n}` }));
    await lesson(ids.A, { staff_id: ids.ada, class_id: ids.jss1, subject_id: ids.maths, date: "2026-12-07", started_at: "2026-12-07T07:00:00Z", ended_at: "2026-12-07T07:40:00Z", scheme_week_id: w[0], coverage: "full" });
    ids.taught = await lesson(ids.A, { staff_id: ids.ada, class_id: ids.jss1, subject_id: ids.maths, slot_id: ids.s1, scheme_week_id: w[1], coverage: "partial" });
    const q = await ins("quiz_questions", { school_id: ids.A, week_id: w[1], kind: "tf", body: "A test statement", options: ["True", "False"], answer: 0, status: "approved", approved_at: "2026-12-14T09:00:00Z" });
    await ins("quizzes", { school_id: ids.A, lesson_id: ids.taught, week_id: w[1], class_id: ids.jss1, subject_id: ids.maths, staff_id: ids.ada, class_name: "JSS1", subject_name: "Maths", topic: "Topic 2",
      question_ids: [q], released_at: "2026-12-14T07:41:00Z", closes_at: "2026-12-14T20:00:00Z", recipients: 20, attempts: 15, average: 40, needs_revision: true });
    // School B has a lesson the same day: it must not appear in A's report.
    const bStaff = await ins("staff", { school_id: ids.B, name: "Other Teacher" });
    await lesson(ids.B, { staff_id: bStaff });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const id of [ids.A, ids.B]) if (id) await db.from("schools").delete().eq("id", id);
  });

  it("adds up the week: taught, missed, scheme pace and quizzes, for this school only", async () => {
    const r = await rep.loadDirectorReport(db, ids.A, "2026-12-14", "2026-12-18", TZ);
    expect(r.parts).toEqual({ timetable: true, scheme: true, quiz: true });
    expect(r.lessons).toMatchObject({ timetabled: 2, taught: 1, unscheduled: 0, missed: 1, covered: { full: 0, partial: 1, none: 0 } });
    expect(r.teachers.map((t) => t.name).sort()).toEqual(["Ada Teacher", "Bayo Teacher"]);
    expect(r.teachers.find((t) => t.name === "Bayo Teacher")).toMatchObject({ timetabled: 1, taught: 0, missed: 1 });
    expect(r.teachers.find((t) => t.name === "Ada Teacher")).toMatchObject({ taught: 1, quizAverage: 40 });
    expect(r.schemes[0]).toMatchObject({ schemeId: ids.scheme, reached: 1, behind: 1, carried: true, nextWeekTopic: "Topic 4", nextWeekQuestions: 0 });
    expect(r.quizzes).toMatchObject({ sent: 1, average: 40, took: 15, recipients: 20 });
    expect(r.quizzes.revise[0]?.topic).toBe("Topic 2");
    expect(r.quizzes.noQuestionsNextWeek).toHaveLength(1);
  });

  it("the morning briefing after that Monday carries the teaching line", async () => {
    const { buildBriefing } = await import("@/lib/briefing-server");
    const b = await buildBriefing(db, ids.A, new Date("2026-12-15T07:30:00Z"));
    expect(b?.text).toContain("Lessons yesterday: 1 of 2 taught, 1 missed; 1 quiz, average 40%, 1 topic needs revision.");
    expect(b?.vars["4"]).toContain("Lessons yesterday:");
  });

  it("with the modules off, the report and the line are empty", async () => {
    await db.from("schools").update({ plan: "standard" }).eq("id", ids.A);
    try {
      const r = await rep.loadDirectorReport(db, ids.A, "2026-12-14", "2026-12-18", TZ);
      expect(r.parts).toEqual({ timetable: false, scheme: false, quiz: false });
      expect(await rep.teachingDay(db, ids.A, "2026-12-14")).toBeNull();
    } finally {
      await db.from("schools").update({ plan: "premium" }).eq("id", ids.A);
    }
  });
});
