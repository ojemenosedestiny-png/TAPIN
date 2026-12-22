/**
 * Computer-based tests on the server, read and written with the service key after the caller's rights are checked.
 * The database picks each student's questions, saves their answers, keeps time and marks (start_cbt, save_cbt_answer,
 * finish_cbt, close_overdue_cbt): the right answers never go to a student's browser until the test has closed, and only
 * if the teacher allows it. Ids only in logs, never names, questions or answers.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { bankToShown, type LayoutItem } from "@/lib/quiz";
import { CBT_BUCKET, CBT_IMAGE_BYTES, CBT_IMAGE_TYPES, cbtImagePath, studentTestState, testWhen, type QuestionInput, type StudentTestState } from "@/lib/cbt";
import { scaleScore, type Scores } from "@/lib/results";
import { ensureSheet, refreshSheetParts, saveScores } from "@/lib/results-server";

type Db = SupabaseClient;
const NONE = "00000000-0000-0000-0000-000000000000";

export const cbtOn = (db: Db, schoolId: string) => schoolHas(db, schoolId, "cbt");

export type TestRow = {
  id: string; school_id: string; class_id: string; subject_id: string; staff_id: string | null; title: string; instructions: string | null;
  minutes: number; opens_at: string; closes_at: string; question_count: number | null; show_answers: boolean; term_id: string | null;
  counts_toward: string | null; status: "draft" | "published"; created_at: string; subject: string; class_name: string;
};
const TEST_COLS = "id, school_id, class_id, subject_id, staff_id, title, instructions, minutes, opens_at, closes_at, question_count, show_answers, term_id, counts_toward, status, created_at, subjects(name), classes(name)";
const toTest = (r: Record<string, unknown>): TestRow => ({
  ...(r as unknown as TestRow),
  subject: (r.subjects as { name: string } | null)?.name ?? "Subject",
  class_name: (r.classes as { name: string } | null)?.name ?? "Class",
});

export async function testById(db: Db, schoolId: string, id: string): Promise<TestRow | null> {
  const { data } = await db.from("cbt_tests").select(TEST_COLS).eq("id", id).eq("school_id", schoolId).is("removed_at", null).maybeSingle();
  return data ? toTest(data) : null;
}

export type TestSummary = TestRow & { questions: number; sat: number; marked: number };

/** Tests of the classes given (null: every class), limited to the subjects allowed per class (null: all). */
export async function testsFor(db: Db, schoolId: string, allowed: (classId: string, subjectId: string) => boolean, classIds: string[] | null, limit = 100): Promise<TestSummary[]> {
  let q = db.from("cbt_tests").select(TEST_COLS).eq("school_id", schoolId).is("removed_at", null).order("opens_at", { ascending: false }).limit(limit);
  if (classIds) q = q.in("class_id", classIds.length ? classIds : [NONE]);
  const { data } = await q;
  const tests = (data ?? []).map(toTest).filter((t) => allowed(t.class_id, t.subject_id));
  if (!tests.length) return [];
  const ids = tests.map((t) => t.id);
  const [{ data: qs }, { data: sit }] = await Promise.all([
    db.from("cbt_questions").select("test_id").in("test_id", ids).limit(20000),
    db.from("cbt_sittings").select("test_id, submitted_at").in("test_id", ids).is("voided_at", null).limit(20000),
  ]);
  const count = (rows: { test_id: string }[] | null, id: string) => (rows ?? []).filter((r) => r.test_id === id).length;
  return tests.map((t) => ({
    ...t, questions: count(qs as { test_id: string }[], t.id), sat: count(sit as { test_id: string }[], t.id),
    marked: ((sit ?? []) as { test_id: string; submitted_at: string | null }[]).filter((s) => s.test_id === t.id && s.submitted_at).length,
  }));
}

export async function createTest(db: Db, o: { schoolId: string; userId: string; staffId: string | null; v: { class_id: string; subject_id: string; title: string; instructions: string | null; minutes: number; question_count: number | null; show_answers: boolean; counts_toward: string | null }; opensAt: Date; closesAt: Date; termId: string | null }): Promise<string | null> {
  const { data, error } = await db.from("cbt_tests").insert({
    school_id: o.schoolId, class_id: o.v.class_id, subject_id: o.v.subject_id, staff_id: o.staffId, created_by: o.userId,
    title: o.v.title, instructions: o.v.instructions, minutes: o.v.minutes, opens_at: o.opensAt.toISOString(), closes_at: o.closesAt.toISOString(),
    question_count: o.v.question_count, show_answers: o.v.show_answers, term_id: o.termId, counts_toward: o.termId ? o.v.counts_toward : null,
  }).select("id").single();
  if (error) { console.error("cbt create", error.message); return null; }
  return data.id as string;
}

export async function updateTest(db: Db, t: TestRow, o: { v: { title: string; instructions: string | null; minutes: number; question_count: number | null; show_answers: boolean; counts_toward: string | null }; opensAt: Date; closesAt: Date; termId: string | null }): Promise<boolean> {
  const { error } = await db.from("cbt_tests").update({
    title: o.v.title, instructions: o.v.instructions, minutes: o.v.minutes, opens_at: o.opensAt.toISOString(), closes_at: o.closesAt.toISOString(),
    question_count: o.v.question_count, show_answers: o.v.show_answers, term_id: o.termId, counts_toward: o.termId ? o.v.counts_toward : null,
  }).eq("id", t.id);
  if (error) console.error("cbt update", error.message);
  return !error;
}

export async function setTestStatus(db: Db, t: TestRow, status: "draft" | "published"): Promise<boolean> {
  const { error } = await db.from("cbt_tests").update({ status }).eq("id", t.id);
  return !error;
}

export async function hasSittings(db: Db, testId: string): Promise<boolean> {
  const { count } = await db.from("cbt_sittings").select("id", { count: "exact", head: true }).eq("test_id", testId);
  return (count ?? 0) > 0;
}

/** Soft-removes a test (sittings and marks stay for the record) and deletes its pictures. */
export async function removeTest(db: Db, t: TestRow): Promise<boolean> {
  const { data: qs } = await db.from("cbt_questions").select("image_path").eq("test_id", t.id).not("image_path", "is", null);
  const { error } = await db.from("cbt_tests").update({ removed_at: new Date().toISOString(), status: "draft" }).eq("id", t.id);
  if (error) return false;
  const paths = (qs ?? []).map((q) => q.image_path as string).filter((p) => p.startsWith(`${t.school_id}/`));
  if (paths.length) await db.storage.from(CBT_BUCKET).remove(paths);
  return true;
}

// ------------------------------------------------------------------ questions

export type QuestionRow = { id: string; kind: "mc" | "tf"; body: string; options: string[]; answer: number; image_path: string | null; sort: number; image?: string | null };

export async function testQuestions(db: Db, t: Pick<TestRow, "id" | "school_id">, withImages = true): Promise<QuestionRow[]> {
  const { data } = await db.from("cbt_questions").select("id, kind, body, options, answer, image_path, sort").eq("test_id", t.id).order("sort").order("created_at").limit(500);
  const rows = (data ?? []) as QuestionRow[];
  if (!withImages) return rows;
  const links = await imageLinks(db, t.school_id, rows.flatMap((q) => (q.image_path ? [q.image_path] : [])));
  return rows.map((q) => ({ ...q, image: q.image_path ? links.get(q.image_path) ?? null : null }));
}

async function imageLinks(db: Db, schoolId: string, paths: string[]): Promise<Map<string, string>> {
  const mine = [...new Set(paths.filter((p) => p.startsWith(`${schoolId}/`)))];
  const out = new Map<string, string>();
  if (!mine.length) return out;
  const { data } = await db.storage.from(CBT_BUCKET).createSignedUrls(mine, 3600);
  for (const r of data ?? []) if (r.path && r.signedUrl) out.set(r.path, r.signedUrl);
  return out;
}

/** Saves a picture for a question (checked type and size), returning its path. */
export async function uploadQuestionImage(db: Db, t: Pick<TestRow, "id" | "school_id">, file: File): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const ext = CBT_IMAGE_TYPES[file.type];
  if (!ext) return { ok: false, error: "Use a JPG, PNG or WebP picture." };
  if (file.size > CBT_IMAGE_BYTES) return { ok: false, error: "The picture is over 3 MB. Use a smaller one." };
  const path = cbtImagePath(t.school_id, t.id, randomUUID(), ext);
  const { error } = await db.storage.from(CBT_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (error) { console.error("cbt image", error.message); return { ok: false, error: "Couldn't upload the picture. Try again." }; }
  return { ok: true, path };
}

const questionError = (m: string) => (/test_started/.test(m) ? "Students have started this test, so its questions can't change." : "Couldn't save the question. Try again.");

export async function addQuestions(db: Db, t: Pick<TestRow, "id" | "school_id">, list: (QuestionInput & { image_path?: string | null })[]): Promise<{ ok: true; added: number } | { ok: false; error: string }> {
  if (!list.length) return { ok: true, added: 0 };
  const { data: last } = await db.from("cbt_questions").select("sort").eq("test_id", t.id).order("sort", { ascending: false }).limit(1).maybeSingle();
  const start = ((last?.sort as number) ?? 0) + 1;
  const { error } = await db.from("cbt_questions").insert(list.map((q, i) => ({
    school_id: t.school_id, test_id: t.id, kind: q.kind, body: q.body, options: q.options, answer: q.answer, image_path: q.image_path ?? null, sort: start + i,
  })));
  if (error) { if (!/test_started/.test(error.message)) console.error("cbt questions", error.message); return { ok: false, error: questionError(error.message) }; }
  return { ok: true, added: list.length };
}

export async function updateQuestion(db: Db, t: Pick<TestRow, "id" | "school_id">, id: string, q: QuestionInput, image: { path: string | null } | null): Promise<{ ok: true } | { ok: false; error: string }> {
  const { data: old } = await db.from("cbt_questions").select("image_path").eq("id", id).eq("test_id", t.id).maybeSingle();
  if (!old) return { ok: false, error: "Question not found." };
  const { error } = await db.from("cbt_questions").update({ kind: q.kind, body: q.body, options: q.options, answer: q.answer, ...(image ? { image_path: image.path } : {}) }).eq("id", id).eq("test_id", t.id);
  if (error) return { ok: false, error: questionError(error.message) };
  if (image && old.image_path && old.image_path !== image.path) await db.storage.from(CBT_BUCKET).remove([old.image_path as string]);
  return { ok: true };
}

export async function deleteQuestion(db: Db, t: Pick<TestRow, "id" | "school_id">, id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (await hasSittings(db, t.id)) return { ok: false, error: questionError("test_started") };
  const { data } = await db.from("cbt_questions").delete().eq("id", id).eq("test_id", t.id).select("image_path").maybeSingle();
  if (data?.image_path) await db.storage.from(CBT_BUCKET).remove([data.image_path as string]);
  return { ok: true };
}

/** The class and subject's approved daily-quiz questions not already in the test (text only). */
export async function quizQuestionsFor(db: Db, t: Pick<TestRow, "id" | "school_id" | "class_id" | "subject_id">): Promise<QuestionInput[]> {
  const { data: schemes } = await db.from("schemes").select("id").eq("school_id", t.school_id).eq("class_id", t.class_id).eq("subject_id", t.subject_id);
  const schemeIds = (schemes ?? []).map((s) => s.id as string);
  if (!schemeIds.length) return [];
  const { data: weeks } = await db.from("scheme_weeks").select("id").in("scheme_id", schemeIds).limit(500);
  const weekIds = (weeks ?? []).map((w) => w.id as string);
  if (!weekIds.length) return [];
  const [{ data: bank }, { data: have }] = await Promise.all([
    db.from("quiz_questions").select("kind, body, options, answer").eq("school_id", t.school_id).in("week_id", weekIds).eq("status", "approved").limit(500),
    db.from("cbt_questions").select("body").eq("test_id", t.id).limit(500),
  ]);
  const seen = new Set((have ?? []).map((h) => (h.body as string).trim().toLowerCase()));
  return ((bank ?? []) as QuestionInput[]).filter((q) => !seen.has(q.body.trim().toLowerCase()) && q.answer < q.options.length);
}

// ------------------------------------------------------------------ results, for the teacher

export type SittingRow = { id: string; student_id: string; started_at: string; deadline: string; submitted_at: string | null; score: number | null; total: number | null; left_count: number };
export type TestResults = {
  roster: { id: string; name: string; admission_no: string | null; sitting: SittingRow | null; voided: number }[];
  average: number | null; questions: { id: string; body: string; asked: number; right: number }[];
};

export async function testResults(db: Db, t: TestRow, now = new Date()): Promise<TestResults> {
  await db.rpc("close_overdue_cbt", { p_test: t.id, p_now: now.toISOString() });
  const [{ data: st }, { data: sit }, qs] = await Promise.all([
    db.from("students").select("id, first_name, last_name, admission_no").eq("school_id", t.school_id).eq("class_id", t.class_id).eq("status", "active").order("first_name").limit(300),
    db.from("cbt_sittings").select("id, student_id, started_at, deadline, submitted_at, score, total, left_count, voided_at, layout").eq("test_id", t.id).limit(2000),
    testQuestions(db, t, false),
  ]);
  const sittings = (sit ?? []) as (SittingRow & { voided_at: string | null; layout: LayoutItem[] })[];
  const live = sittings.filter((s) => !s.voided_at);
  const students = ((st ?? []) as { id: string; first_name: string; last_name: string; admission_no: string | null }[])
    .map((s) => ({ id: s.id, name: `${s.first_name} ${s.last_name}`.trim(), admission_no: s.admission_no }));
  const moved = live.map((s) => s.student_id).filter((id) => !students.some((s) => s.id === id));
  if (moved.length) {
    const { data } = await db.from("students").select("id, first_name, last_name, admission_no").in("id", moved);
    for (const s of (data ?? []) as { id: string; first_name: string; last_name: string; admission_no: string | null }[]) students.push({ id: s.id, name: `${s.first_name} ${s.last_name}`.trim(), admission_no: s.admission_no });
  }
  const done = live.filter((s) => s.submitted_at && s.total);
  const average = done.length ? Math.round((done.reduce((a, s) => a + (s.score as number) / (s.total as number), 0) / done.length) * 1000) / 10 : null;
  const doneIds = done.map((s) => s.id);
  const { data: ans } = doneIds.length ? await db.from("cbt_answers").select("question_id, correct").in("sitting_id", doneIds).limit(50000) : { data: [] };
  const asked = new Map<string, number>(), right = new Map<string, number>();
  for (const s of done) for (const item of s.layout ?? []) asked.set(item.q, (asked.get(item.q) ?? 0) + 1);
  for (const a of (ans ?? []) as { question_id: string; correct: boolean | null }[]) if (a.correct) right.set(a.question_id, (right.get(a.question_id) ?? 0) + 1);
  return {
    roster: students.map((s) => ({ ...s, sitting: live.find((x) => x.student_id === s.id) ?? null, voided: sittings.filter((x) => x.student_id === s.id && x.voided_at).length })),
    average,
    questions: qs.map((q) => ({ id: q.id, body: q.body, asked: asked.get(q.id) ?? 0, right: right.get(q.id) ?? 0 })),
  };
}

/** Lets a student sit again: the old sitting is voided (kept for the record). */
export async function allowResit(db: Db, t: TestRow, sittingId: string, userId: string): Promise<boolean> {
  const { data, error } = await db.from("cbt_sittings").update({ voided_at: new Date().toISOString(), voided_by: userId })
    .eq("id", sittingId).eq("test_id", t.id).is("voided_at", null).select("id").maybeSingle();
  return !error && !!data;
}

/** Puts every marked sitting's score, scaled to the part's maximum, into the subject's score sheet for the term. */
export async function copyToScores(db: Db, t: TestRow, o: { userId: string; staffId: string | null }): Promise<{ ok: true; copied: number; part: string } | { ok: false; error: string }> {
  if (!t.term_id || !t.counts_toward) return { ok: false, error: "This test doesn't count toward a score part." };
  await db.rpc("close_overdue_cbt", { p_test: t.id, p_now: new Date().toISOString() });
  const base = await ensureSheet(db, { schoolId: t.school_id, termId: t.term_id, classId: t.class_id, subjectId: t.subject_id, staffId: o.staffId });
  if (!base) return { ok: false, error: "This class's results are published, so scores are locked." };
  const sheet = await refreshSheetParts(db, base);
  if (sheet.status !== "draft") return { ok: false, error: "The score sheet was submitted. Send it back first." };
  const part = sheet.parts.find((p) => p.key === t.counts_toward);
  if (!part) return { ok: false, error: "The score part this test counts toward no longer exists. Edit the test and choose another." };
  const [{ data: sit }, { data: existing }] = await Promise.all([
    db.from("cbt_sittings").select("student_id, score, total").eq("test_id", t.id).is("voided_at", null).not("submitted_at", "is", null),
    db.from("result_scores").select("student_id, scores").eq("sheet_id", sheet.id),
  ]);
  const old = new Map(((existing ?? []) as { student_id: string; scores: Scores }[]).map((r) => [r.student_id, r.scores ?? {}]));
  const { data: inClass } = await db.from("students").select("id").eq("school_id", t.school_id).eq("class_id", t.class_id);
  const allowed = new Set([...(inClass ?? []).map((s) => s.id as string), ...old.keys()]);
  const updates = ((sit ?? []) as { student_id: string; score: number; total: number }[]).map((s) => ({
    studentId: s.student_id, scores: { ...(old.get(s.student_id) ?? {}), [part.key]: scaleScore(s.score, s.total, part.max) },
  }));
  const r = await saveScores(db, sheet, o.userId, updates, allowed);
  return r.ok ? { ok: true, copied: r.saved, part: part.name } : r;
}

// ------------------------------------------------------------------ the student's side

export type CbtStudent = { id: string; schoolId: string; classId: string | null; timezone: string };

export async function cbtStudent(db: Db, userId: string): Promise<CbtStudent | null> {
  const { data } = await db.from("students").select("id, school_id, class_id, schools(timezone)").eq("login_id", userId).eq("status", "active").maybeSingle();
  if (!data || !(await cbtOn(db, data.school_id as string))) return null;
  return { id: data.id as string, schoolId: data.school_id as string, classId: (data.class_id as string) ?? null, timezone: (data.schools as unknown as { timezone: string } | null)?.timezone ?? "Africa/Lagos" };
}

export type StudentTest = { id: string; title: string; subject: string; minutes: number; opens_at: string; closes_at: string; state: StudentTestState; score: number | null; total: number | null };

/** The class's published tests from the last 30 days and the next 14: open and in progress first. */
export async function studentTests(db: Db, s: CbtStudent, now = new Date()): Promise<StudentTest[]> {
  if (!s.classId) return [];
  const from = new Date(now.getTime() - 30 * 86_400_000).toISOString(), to = new Date(now.getTime() + 14 * 86_400_000).toISOString();
  const { data } = await db.from("cbt_tests").select("id, title, minutes, opens_at, closes_at, subjects(name)").eq("school_id", s.schoolId).eq("class_id", s.classId)
    .eq("status", "published").is("removed_at", null).gte("closes_at", from).lte("opens_at", to).order("opens_at").limit(50);
  const tests = (data ?? []) as unknown as { id: string; title: string; minutes: number; opens_at: string; closes_at: string; subjects: { name: string } | null }[];
  const { data: sit } = tests.length ? await db.from("cbt_sittings").select("test_id, submitted_at, deadline, score, total").eq("student_id", s.id).is("voided_at", null).in("test_id", tests.map((t) => t.id)) : { data: [] };
  const mine = new Map(((sit ?? []) as { test_id: string; submitted_at: string | null; deadline: string; score: number | null; total: number | null }[]).map((x) => [x.test_id, x]));
  const order: Record<StudentTestState, number> = { in_progress: 0, open: 1, upcoming: 2, done: 3, missed: 4 };
  return tests.map((t) => {
    const x = mine.get(t.id) ?? null;
    return { id: t.id, title: t.title, subject: t.subjects?.name ?? "Subject", minutes: t.minutes, opens_at: t.opens_at, closes_at: t.closes_at, state: studentTestState(t, x, now), score: x?.score ?? null, total: x?.total ?? null };
  }).sort((a, b) => order[a.state] - order[b.state] || a.opens_at.localeCompare(b.opens_at));
}

export type ShownCbtQuestion = { id: string; body: string; options: string[]; image: string | null; chosen: number | null };
export type SittingView =
  | { mode: "intro"; test: StudentTestInfo; when: "upcoming" | "open" | "closed" }
  | { mode: "take"; test: StudentTestInfo; sittingId: string; deadline: string; questions: ShownCbtQuestion[] }
  | { mode: "done"; test: StudentTestInfo; score: number | null; total: number | null; review: ReviewItem[] | null; reviewLater: boolean };
export type StudentTestInfo = { id: string; title: string; subject: string; instructions: string | null; minutes: number; opens_at: string; closes_at: string; questionCount: number | null };
export type ReviewItem = { id: string; body: string; options: string[]; chosen: number | null; answer: number; correct: boolean; image: string | null };

async function studentTestRow(db: Db, s: CbtStudent, testId: string): Promise<TestRow | null> {
  if (!s.classId) return null;
  const { data } = await db.from("cbt_tests").select(TEST_COLS).eq("id", testId).eq("school_id", s.schoolId).eq("class_id", s.classId).eq("status", "published").is("removed_at", null).maybeSingle();
  return data ? toTest(data) : null;
}

const info = (t: TestRow): StudentTestInfo => ({ id: t.id, title: t.title, subject: t.subject, instructions: t.instructions, minutes: t.minutes, opens_at: t.opens_at, closes_at: t.closes_at, questionCount: t.question_count });

/** What the student sees on the test's page: its intro, their questions (no answers) or their result. */
export async function sittingView(db: Db, s: CbtStudent, testId: string, now = new Date()): Promise<SittingView | null> {
  const t = await studentTestRow(db, s, testId);
  if (!t) return null;
  const { data: sit } = await db.from("cbt_sittings").select("id, layout, deadline, submitted_at, score, total").eq("test_id", t.id).eq("student_id", s.id).is("voided_at", null).maybeSingle();
  if (!sit) return { mode: "intro", test: info(t), when: testWhen(t, now) };
  if (!sit.submitted_at && now.getTime() > new Date(sit.deadline as string).getTime() + 10_000) {
    await db.rpc("finish_cbt", { p_sitting: sit.id, p_student: s.id, p_now: now.toISOString() });
    return sittingView(db, s, testId, now);
  }
  const layout = (sit.layout ?? []) as LayoutItem[];
  const ids = layout.map((l) => l.q);
  const closed = now >= new Date(t.closes_at);
  const review = !!sit.submitted_at && closed && t.show_answers;
  const [{ data: bank }, { data: ans }] = await Promise.all([
    db.from("cbt_questions").select(review ? "id, body, options, image_path, answer" : "id, body, options, image_path").in("id", ids.length ? ids : [NONE]),
    db.from("cbt_answers").select("question_id, chosen, correct").eq("sitting_id", sit.id),
  ]);
  const byId = new Map(((bank ?? []) as unknown as { id: string; body: string; options: string[]; image_path: string | null; answer?: number }[]).map((q) => [q.id, q]));
  const saved = new Map(((ans ?? []) as { question_id: string; chosen: number | null; correct: boolean | null }[]).map((a) => [a.question_id, a]));
  const links = await imageLinks(db, s.schoolId, [...byId.values()].flatMap((q) => (q.image_path ? [q.image_path] : [])));
  if (sit.submitted_at) {
    return {
      mode: "done", test: info(t), score: sit.score as number, total: sit.total as number, reviewLater: !!sit.submitted_at && !closed && t.show_answers,
      review: review ? layout.flatMap((item) => {
        const q = byId.get(item.q);
        if (!q || q.answer == null) return [];
        const a = saved.get(item.q);
        return [{ id: q.id, body: q.body, options: item.o.map((i) => q.options[i] ?? ""), chosen: bankToShown(item, a?.chosen ?? null), answer: bankToShown(item, q.answer) ?? 0, correct: !!a?.correct, image: q.image_path ? links.get(q.image_path) ?? null : null }];
      }) : null,
    };
  }
  return {
    mode: "take", test: info(t), sittingId: sit.id as string, deadline: sit.deadline as string,
    questions: layout.flatMap((item) => {
      const q = byId.get(item.q);
      if (!q) return [];
      return [{ id: q.id, body: q.body, options: item.o.map((i) => q.options[i] ?? ""), image: q.image_path ? links.get(q.image_path) ?? null : null, chosen: bankToShown(item, saved.get(item.q)?.chosen ?? null) }];
    }),
  };
}

export type CbtCall = "started" | "done" | "not_open" | "closed" | "no_questions" | "not_found" | "not_yours" | "saved" | "time_up" | "not_in_test" | "marked" | "failed";

export async function startSitting(db: Db, s: CbtStudent, testId: string, now = new Date()): Promise<CbtCall> {
  if (!(await studentTestRow(db, s, testId))) return "not_found";
  const { data, error } = await db.rpc("start_cbt", { p_test: testId, p_student: s.id, p_now: now.toISOString() });
  if (error) { console.error("cbt start", error.message); return "failed"; }
  return (data as { status: CbtCall }).status;
}

export async function saveAnswer(db: Db, s: CbtStudent, sittingId: string, questionId: string, shown: number | null, now = new Date()): Promise<CbtCall> {
  const { data, error } = await db.rpc("save_cbt_answer", { p_sitting: sittingId, p_student: s.id, p_question: questionId, p_shown: shown, p_now: now.toISOString() });
  if (error) { console.error("cbt save", error.message); return "failed"; }
  return (data as { status: CbtCall }).status;
}

export async function finishSitting(db: Db, s: CbtStudent, sittingId: string, now = new Date()): Promise<CbtCall> {
  const { data, error } = await db.rpc("finish_cbt", { p_sitting: sittingId, p_student: s.id, p_now: now.toISOString() });
  if (error) { console.error("cbt finish", error.message); return "failed"; }
  return (data as { status: CbtCall }).status;
}

export async function noteLeave(db: Db, s: CbtStudent, sittingId: string): Promise<void> {
  await db.rpc("note_cbt_leave", { p_sitting: sittingId, p_student: s.id });
}

