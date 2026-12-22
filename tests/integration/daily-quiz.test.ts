/**
 * The daily quiz against the real database (migration 20270119000001): released only after tap-out as covered, only to
 * the students in that lesson, one attempt, shuffled per student, marked at once, school walls, the module switch.
 * Claude is replaced by a stub (no charges). Two throwaway schools, deleted after.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/daily-quiz.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { localDate, localTime } from "@/lib/time";
import { addDays, minutesOf } from "@/lib/lesson-loop";
import type { LayoutItem } from "@/lib/quiz";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const TZ = "Africa/Lagos";
const nowMin = minutesOf(localTime(new Date(), TZ));
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service && nowMin >= 90;

const tag = `quiz-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const today = localDate(new Date(), TZ);
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

let db: SupabaseClient, teacherA: SupabaseClient, teacherB: SupabaseClient, studentLogin: SupabaseClient;
let quiz: typeof import("@/lib/quiz-server");
let reader: typeof import("@/lib/class-reader-server");
const ids: Record<string, string> = {};
const kids: string[] = [];
const logins: string[] = [];
const questions: { id: string; answer: number }[] = [];

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function login(email: string, row?: Record<string, unknown>): Promise<{ client: SupabaseClient; id: string }> {
  const { data: u } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  logins.push(u.user!.id);
  if (row) await db.from("users").insert({ id: u.user!.id, email, ...row });
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  return { client: c, id: u.user!.id };
}
const lesson = (week: string | null) => ins("lessons", {
  school_id: ids.A, staff_id: ids.ada, class_id: ids.jss1, subject_id: ids.maths, class_name: "JSS1", subject_name: "Maths",
  date: today, started_at: ago(40), status: "open", scheme_week_id: week,
});
const tap = (student: string, at: string, direction: "in" | "out") => db.from("class_taps").insert({
  school_id: ids.A, class_id: ids.jss1, student_id: student, date: today, tapped_at: at, client_id: `qt-${randomUUID()}`,
  direction, reason: direction === "out" ? "toilet" : null,
});
const end = (lessonId: string, coverage: "full" | "partial" | "none") =>
  reader.endLessonById(db, { schoolId: ids.A, lessonId, staffId: ids.ada, coverage, coverageNote: null });
const me = (i: number) => ({ id: kids[i]!, schoolId: ids.A, classId: ids.jss1, timezone: TZ });
const rightAnswers = (layout: LayoutItem[]) => Object.fromEntries(layout.map((l) => [l.q, l.o.indexOf(questions.find((q) => q.id === l.q)!.answer)]));

describe.skipIf(!enabled)("the daily quiz", () => {
  beforeAll(async () => {
    quiz = await import("@/lib/quiz-server");
    reader = await import("@/lib/class-reader-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { error: ready } = await db.from("quizzes").select("id").limit(1);
    if (ready) throw new Error("Run the database update (20270119000001_daily_quiz) first.");
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "premium" });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium" });
    ids.jss1 = await ins("classes", { school_id: ids.A, name: "JSS1" });
    ids.maths = await ins("subjects", { school_id: ids.A, name: "Maths" });
    ids.ada = await ins("staff", { school_id: ids.A, name: "Ada Teacher" });
    ids.bayo = await ins("staff", { school_id: ids.B, name: "Bayo Teacher" });
    const term = await ins("academic_terms", { school_id: ids.A, name: "First term", starts_on: addDays(today, -14), ends_on: addDays(today, 60) });
    const scheme = await ins("schemes", { school_id: ids.A, term_id: term, class_id: ids.jss1, subject_id: ids.maths });
    ids.week = await ins("scheme_weeks", { school_id: ids.A, scheme_id: scheme, week_no: 2, topic: "Fractions", objectives: ["Add halves"], notes: "Half is one of two equal parts." });
    ids.empty = await ins("scheme_weeks", { school_id: ids.A, scheme_id: scheme, week_no: 3, topic: "Decimals" });
    for (let i = 0; i < 7; i++) {
      const answer = i % 4;
      questions.push({ id: await ins("quiz_questions", { school_id: ids.A, week_id: ids.week, kind: "mc", body: `Question number ${i}`, options: ["w", "x", "y", "z"], answer, explanation: `Because ${i}.`, status: "approved", approved_at: new Date().toISOString() }), answer });
    }
    ids.draft = await ins("quiz_questions", { school_id: ids.A, week_id: ids.week, kind: "tf", body: "A draft question", options: ["True", "False"], answer: 0 });
    for (const n of ["Ada", "Bola", "Chi", "Dayo"]) kids.push(await ins("students", { school_id: ids.A, admission_no: `${tag}-${n}`, first_name: n, last_name: "Test", class_id: ids.jss1 }));
    teacherA = (await login(`${tag}-a@example.com`, { name: "Teacher A", role: "teacher", school_id: ids.A, staff_id: ids.ada })).client;
    teacherB = (await login(`${tag}-b@example.com`, { name: "Teacher B", role: "teacher", school_id: ids.B, staff_id: ids.bayo })).client;
    const s = await login(`${tag}-s@example.com`);
    await db.from("students").update({ login_id: s.id }).eq("id", kids[0]);
    studentLogin = s.client;
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const id of [ids.A, ids.B]) if (id) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("releases only after tap-out as covered, to the students in that lesson", async () => {
    ids.lesson = await lesson(ids.week);
    await tap(kids[0]!, ago(60), "in"); // in class before the lesson started
    await tap(kids[1]!, ago(20), "in"); // came in during it
    await tap(kids[2]!, ago(70), "in"); await tap(kids[2]!, ago(50), "out"); // left before it started
    expect(await quiz.releaseQuiz(db, ids.lesson)).toBe("not_ready"); // still open
    expect((await db.from("quizzes").select("id").eq("lesson_id", ids.lesson)).data).toHaveLength(0);

    await end(ids.lesson, "partial");
    const { data: q } = await db.from("quizzes").select("id, question_ids, recipients, topic, closes_at").eq("lesson_id", ids.lesson).single();
    expect(q!.question_ids).toHaveLength(5);
    expect(q!.question_ids).not.toContain(ids.draft);
    expect(q).toMatchObject({ recipients: 2, topic: "Fractions" });
    ids.quiz = q!.id;
    const { data: r } = await db.from("quiz_recipients").select("student_id").eq("quiz_id", ids.quiz);
    expect(r!.map((x) => x.student_id).sort()).toEqual([kids[0], kids[1]].sort());
    expect(await quiz.releaseQuiz(db, ids.lesson)).toBe("exists");
  });

  it("each student gets their own order; questions come without answers", async () => {
    const a = await quiz.studentQuiz(db, me(0), ids.quiz);
    const b = await quiz.studentQuiz(db, me(1), ids.quiz);
    expect(a?.mode).toBe("take");
    if (a?.mode !== "take" || b?.mode !== "take") throw new Error("not open");
    expect(a.questions).toHaveLength(5);
    expect(JSON.stringify(a.questions)).not.toMatch(/"answer"|explanation/);
    const { data: lay } = await db.from("quiz_recipients").select("layout").eq("quiz_id", ids.quiz);
    expect(JSON.stringify(lay![0]!.layout)).not.toBe(JSON.stringify(lay![1]!.layout));
    expect(await quiz.studentQuiz(db, me(3), ids.quiz)).toBeNull(); // Dayo wasn't in class
  });

  it("marks at once, shows the explanations, and allows one attempt", async () => {
    const { data: r } = await db.from("quiz_recipients").select("layout").eq("quiz_id", ids.quiz).eq("student_id", kids[0]).single();
    expect(await quiz.submitStudentQuiz(db, me(0), ids.quiz, rightAnswers(r!.layout as LayoutItem[]))).toBe("marked");
    const v = await quiz.studentQuiz(db, me(0), ids.quiz);
    expect(v).toMatchObject({ mode: "done", score: 5, total: 5 });
    if (v?.mode === "done") expect(v.results.every((x) => x.correct && x.explanation.startsWith("Because"))).toBe(true);
    expect(await quiz.submitStudentQuiz(db, me(0), ids.quiz, {})).toBe("done");
    expect(await quiz.submitStudentQuiz(db, me(3), ids.quiz, {})).toBe("not_yours");
    expect(await quiz.submitStudentQuiz(db, me(1), ids.quiz, {})).toBe("marked"); // Bola answers nothing: 0/5
    const { data: z } = await db.from("quizzes").select("attempts, average, needs_revision").eq("id", ids.quiz).single();
    expect(z).toMatchObject({ attempts: 2, needs_revision: false });
    expect(Number(z!.average)).toBe(50);
    expect((await db.from("quiz_answers").select("question_id").in("attempt_id", ((await db.from("quiz_attempts").select("id").eq("quiz_id", ids.quiz)).data ?? []).map((t) => t.id))).data).toHaveLength(10);
  });

  it("the teacher sends it to an absent student; a low average marks the topic for revision", async () => {
    const { data: n } = await db.rpc("quiz_add_students", { p_quiz: ids.quiz, p_students: [kids[2]] });
    expect(n).toBe(1);
    expect(await quiz.submitStudentQuiz(db, me(2), ids.quiz, {})).toBe("marked");
    const d = await quiz.quizDetail(db, ids.A, ids.quiz);
    expect(d).toMatchObject({ recipients: 3, attempts: 3, needs_revision: true, notSent: 1 });
    expect(Math.round(d!.average!)).toBe(33);
    expect(d!.students.find((s) => s.id === kids[2])).toMatchObject({ reason: "added", score: 0 });
    expect(await quiz.revisionNote(db, ids.A, ids.jss1, ids.maths)).toEqual({ topic: "Fractions", average: 33 });
    expect((await quiz.studentQuizzes(db, me(0))).find((c) => c.id === ids.quiz)).toMatchObject({ state: "done", score: 5 });
  });

  it("sends nothing when not covered, and records lessons with no questions", async () => {
    const none = await lesson(ids.week);
    await end(none, "none");
    expect((await db.from("quizzes").select("id").eq("lesson_id", none)).data).toHaveLength(0);
    const empty = await lesson(ids.empty);
    await end(empty, "full");
    expect((await db.from("quizzes").select("id").eq("lesson_id", empty)).data).toHaveLength(0);
    expect((await db.from("quiz_skips").select("reason").eq("lesson_id", empty).single()).data).toEqual({ reason: "no_questions" });
  });

  it("keeps schools apart; students and teachers can't write or mark", async () => {
    expect((await teacherA.from("quizzes").select("id")).data!.length).toBeGreaterThan(0);
    expect((await teacherA.from("quiz_questions").select("id")).data).toHaveLength(8);
    expect((await teacherB.from("quizzes").select("id")).data).toHaveLength(0);
    expect((await teacherB.from("quiz_questions").select("id")).data).toHaveLength(0);
    expect((await teacherB.from("quiz_attempts").select("id")).data).toHaveLength(0);
    expect((await studentLogin.from("quiz_questions").select("id")).data).toHaveLength(0);
    expect((await studentLogin.from("quiz_answers").select("question_id")).data).toHaveLength(0);
    expect((await studentLogin.rpc("submit_quiz", { p_quiz: ids.quiz, p_student: kids[0], p_answers: {} })).error).not.toBeNull();
    expect((await teacherA.rpc("release_quiz", { p_lesson: ids.lesson })).error).not.toBeNull();
    expect((await teacherA.from("quiz_questions").update({ status: "draft", approved_at: null }).eq("id", questions[0]!.id).select("id")).data ?? []).toHaveLength(0);
    expect((await teacherA.from("quiz_questions").insert({ school_id: ids.A, week_id: ids.week, kind: "tf", body: "Sneaky question", options: ["True", "False"], answer: 0 })).error).not.toBeNull();
  });

  it("Claude's drafts arrive as drafts (stubbed: no charges)", async () => {
    const stub = { draft: async () => ({ questions: [
      { kind: "mc" as const, question: "Which is half of 8?", options: ["4", "2", "8", "16"], answer: 0, explanation: "8 ÷ 2 = 4." },
      { kind: "tf" as const, question: "A half is bigger than a whole.", options: [], answer: 1, explanation: "A whole is two halves." },
      { kind: "mc" as const, question: "Broken", options: ["1"], answer: 0, explanation: "" },
    ] }) };
    expect(await quiz.generateQuestions(db, { schoolId: ids.A, weekId: ids.empty, userId: logins[0]! }, stub)).toEqual({ ok: 2 });
    const { data } = await db.from("quiz_questions").select("status, source, kind").eq("week_id", ids.empty);
    expect(data).toHaveLength(2);
    expect(data!.every((q) => q.status === "draft" && q.source === "ai")).toBe(true);
  });

  it("parents see scores only when the school turns it on", async () => {
    expect((await quiz.parentQuizScores(db, ids.A, [kids[0]!])).size).toBe(0);
    await db.from("quiz_settings").upsert({ school_id: ids.A, parents_see: true });
    expect((await quiz.parentQuizScores(db, ids.A, [kids[0]!])).get(kids[0]!)).toMatchObject([{ subject: "Maths", score: 5, total: 5 }]);
  });

  it("with the module off, nothing is released or shown", async () => {
    await db.from("schools").update({ plan: "standard" }).eq("id", ids.A);
    try {
      const l = await lesson(ids.week);
      await db.from("lessons").update({ status: "closed", ended_at: new Date().toISOString(), coverage: "full" }).eq("id", l);
      expect(await quiz.releaseQuiz(db, l)).toBe("off");
      expect(await quiz.quizStudent(db, logins[2]!)).toBeNull();
      expect((await teacherA.from("quizzes").select("id")).data).toHaveLength(0);
      expect(await quiz.revisionNote(db, ids.A, ids.jss1, ids.maths)).toBeNull();
      expect((await quiz.parentQuizScores(db, ids.A, [kids[0]!])).size).toBe(0);
    } finally {
      await db.from("schools").update({ plan: "premium" }).eq("id", ids.A);
    }
  });
});
