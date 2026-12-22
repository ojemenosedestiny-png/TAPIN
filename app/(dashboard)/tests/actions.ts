"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { fieldErrors } from "@/lib/validation";
import { zonedInstant } from "@/lib/lesson-loop";
import { readSheetRows } from "@/lib/excel";
import { schoolHas } from "@/lib/plans";
import { canTeach } from "@/lib/assignments";
import { teachRights } from "@/lib/teach-server";
import { MAX_OPTIONS, MAX_QUESTIONS, questionSchema, questionsFromSheet, testSchema } from "@/lib/cbt";
import {
  addQuestions, allowResit, copyToScores, createTest, deleteQuestion, hasSittings, quizQuestionsFor, removeTest, setTestStatus,
  testById, testQuestions, updateQuestion, updateTest, uploadQuestionImage, type TestRow,
} from "@/lib/cbt-server";
import { resultSettings } from "@/lib/results-server";
import type { ActionState } from "@/components/forms/field";

async function ctx() {
  const user = await requireSchoolArea("tests");
  await requireFeature(user.schoolId, "cbt");
  const db = createAdminClient();
  const [rights, { data: school }] = await Promise.all([teachRights(db, user), db.from("schools").select("timezone").eq("id", user.schoolId).single()]);
  return { user, db, rights, tz: school?.timezone ?? "Africa/Lagos", admin: isAdminRole(user.role) };
}
type Ctx = Awaited<ReturnType<typeof ctx>>;

const NOT_YOURS = { errors: { _form: "You can only do this for the classes and subjects you teach." } };

async function myTest(c: Ctx, raw: FormDataEntryValue | null): Promise<TestRow | null> {
  const id = z.uuid().safeParse(raw);
  if (!id.success) return null;
  const t = await testById(c.db, c.user.schoolId, id.data);
  return t && canTeach(c.rights, t.class_id, t.subject_id) ? t : null;
}

/** Reads and checks the test form: times in the school's time zone, and the term it counts in. */
async function readTestForm(c: Ctx, fd: FormData) {
  const parsed = testSchema.safeParse({
    class_id: fd.get("class_id"), subject_id: fd.get("subject_id"), title: String(fd.get("title") ?? ""), instructions: String(fd.get("instructions") ?? ""),
    minutes: fd.get("minutes"), open_date: String(fd.get("open_date") ?? ""), open_time: String(fd.get("open_time") ?? ""),
    close_date: String(fd.get("close_date") ?? ""), close_time: String(fd.get("close_time") ?? ""), question_count: String(fd.get("question_count") ?? ""),
    show_answers: fd.get("show_answers") === "on", counts_toward: String(fd.get("counts_toward") ?? ""),
  });
  if (!parsed.success) return { error: { errors: fieldErrors(parsed.error) } as ActionState };
  const v = parsed.data;
  const opensAt = zonedInstant(v.open_date, v.open_time, c.tz), closesAt = zonedInstant(v.close_date, v.close_time, c.tz);
  if (closesAt <= opensAt) return { error: { errors: { close_date: "It must close after it opens." } } };
  if (closesAt.getTime() - opensAt.getTime() > 60 * 86_400_000) return { error: { errors: { close_date: "Keep it open for at most 60 days." } } };
  if (closesAt.getTime() < Date.now()) return { error: { errors: { close_date: "Choose a closing time that hasn't passed." } } };
  let termId: string | null = null;
  if (v.counts_toward) {
    if (!(await schoolHas(c.db, c.user.schoolId, "results"))) return { error: { errors: { counts_toward: "Results aren't on for your school." } } };
    const settings = await resultSettings(c.db, c.user.schoolId);
    if (!settings.parts.some((p) => p.key === v.counts_toward)) return { error: { errors: { counts_toward: "Choose a score part." } } };
    const { data: term } = await c.db.from("academic_terms").select("id").eq("school_id", c.user.schoolId).lte("starts_on", v.open_date).gte("ends_on", v.open_date).maybeSingle();
    if (!term) return { error: { errors: { counts_toward: "No term covers the day this test opens, so it can't count toward results. Add the term first." } } };
    termId = term.id as string;
  }
  return { v, opensAt, closesAt, termId };
}

export async function createTestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const f = await readTestForm(c, fd);
  if (f.error || !f.v) return f.error!;
  if (!canTeach(c.rights, f.v.class_id, f.v.subject_id)) return NOT_YOURS;
  const [{ data: cls }, { data: subj }] = await Promise.all([
    c.db.from("classes").select("id").eq("id", f.v.class_id).eq("school_id", c.user.schoolId).maybeSingle(),
    c.db.from("subjects").select("id").eq("id", f.v.subject_id).eq("school_id", c.user.schoolId).maybeSingle(),
  ]);
  if (!cls || !subj) return NOT_YOURS;
  if (!(await checkRateLimitShared(`cbt-create:${c.user.id}`, { max: 30, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many tests in an hour. Please wait a little." } };
  const id = await createTest(c.db, { schoolId: c.user.schoolId, userId: c.user.id, staffId: c.rights.staffId, v: f.v, opensAt: f.opensAt!, closesAt: f.closesAt!, termId: f.termId ?? null });
  if (!id) return { errors: { _form: "Couldn't create the test. Try again." } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "cbt.create", entity: "cbt_tests", entityId: id, details: {} });
  redirect(`/tests/${id}`);
}

export async function updateTestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const t = await myTest(c, fd.get("test_id"));
  if (!t) return NOT_YOURS;
  fd.set("class_id", t.class_id); fd.set("subject_id", t.subject_id);
  const f = await readTestForm(c, fd);
  if (f.error || !f.v) return f.error!;
  if (!(await updateTest(c.db, t, { v: f.v, opensAt: f.opensAt!, closesAt: f.closesAt!, termId: f.termId ?? null }))) return { errors: { _form: "Couldn't save. Try again." } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "cbt.update", entity: "cbt_tests", entityId: t.id, details: {} });
  revalidatePath(`/tests/${t.id}`);
  return { ok: "Saved." };
}

export async function publishTestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const t = await myTest(c, fd.get("test_id"));
  if (!t) return NOT_YOURS;
  if (fd.get("intent") === "unpublish") {
    if (await hasSittings(c.db, t.id)) return { errors: { _form: "Students have started this test, so it stays published. Change its closing time instead." } };
    await setTestStatus(c.db, t, "draft");
    revalidatePath(`/tests/${t.id}`);
    return { ok: "Back to draft. Students can't see it." };
  }
  const qs = await testQuestions(c.db, t, false);
  if (!qs.length) return { errors: { _form: "Add at least one question first." } };
  if (t.question_count && t.question_count > qs.length) return { errors: { _form: `The test shows ${t.question_count} questions but has only ${qs.length}. Add more, or show fewer.` } };
  await setTestStatus(c.db, t, "published");
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "cbt.publish", entity: "cbt_tests", entityId: t.id, details: { questions: qs.length } });
  revalidatePath(`/tests/${t.id}`);
  return { ok: "Published. Students in the class see it in My Day and can start it once it opens." };
}

export async function removeTestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const t = await myTest(c, fd.get("test_id"));
  if (!t) return NOT_YOURS;
  if (!(await removeTest(c.db, t))) return { errors: { _form: "Couldn't remove it." } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "cbt.remove", entity: "cbt_tests", entityId: t.id, details: {} });
  redirect("/tests");
}

// ------------------------------------------------------------------ questions

export async function saveQuestionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const t = await myTest(c, fd.get("test_id"));
  if (!t) return NOT_YOURS;
  if (!(await checkRateLimitShared(`cbt-question:${c.user.id}`, { max: 400, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many changes in an hour. Please wait a little." } };
  const parsed = questionSchema.safeParse({
    kind: fd.get("kind"), body: String(fd.get("body") ?? ""),
    options: Array.from({ length: MAX_OPTIONS }, (_, i) => String(fd.get(`option_${i}`) ?? "")), answer: fd.get("answer") ?? -1,
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const editing = z.uuid().safeParse(fd.get("question_id"));
  if (!editing.success && (await testQuestions(c.db, t, false)).length >= MAX_QUESTIONS) return { errors: { _form: `A test has at most ${MAX_QUESTIONS} questions.` } };
  let image: { path: string | null } | null = fd.get("remove_image") === "on" ? { path: null } : null;
  const file = fd.get("image");
  if (file instanceof File && file.size) {
    const up = await uploadQuestionImage(c.db, t, file);
    if (!up.ok) return { errors: { image: up.error } };
    image = { path: up.path };
  }
  const r = editing.success
    ? await updateQuestion(c.db, t, editing.data, parsed.data, image)
    : await addQuestions(c.db, t, [{ ...parsed.data, image_path: image?.path ?? null }]);
  if (!r.ok) return { errors: { _form: r.error } };
  revalidatePath(`/tests/${t.id}`);
  return { ok: editing.success ? "Question saved." : "Question added." };
}

export async function deleteQuestionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const t = await myTest(c, fd.get("test_id"));
  const qid = z.uuid().safeParse(fd.get("question_id"));
  if (!t || !qid.success) return NOT_YOURS;
  const r = await deleteQuestion(c.db, t, qid.data);
  if (!r.ok) return { errors: { _form: r.error } };
  revalidatePath(`/tests/${t.id}`);
  return { ok: "Question removed." };
}

export async function importQuestionsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const t = await myTest(c, fd.get("test_id"));
  if (!t) return NOT_YOURS;
  const file = fd.get("file");
  if (!(file instanceof File) || !file.size) return { errors: { file: "Choose an Excel file." } };
  if (file.size > 2 * 1024 * 1024) return { errors: { file: "The file is over 2 MB." } };
  if (!(await checkRateLimitShared(`cbt-import:${c.user.id}`, { max: 30, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many uploads in an hour. Please wait a little." } };
  const read = await readSheetRows(await file.arrayBuffer(), MAX_QUESTIONS);
  if (!read.ok) return { errors: { file: read.error } };
  const { questions, errors } = questionsFromSheet(read.rows);
  if (errors.length) return { errors: { _form: errors.slice(0, 5).join(" ") + (errors.length > 5 ? ` (and ${errors.length - 5} more)` : "") } };
  if (!questions.length) return { errors: { file: "No questions found. Keep the headers from the template: Question, Option A, Option B..., Answer." } };
  const have = (await testQuestions(c.db, t, false)).length;
  if (have + questions.length > MAX_QUESTIONS) return { errors: { _form: `A test has at most ${MAX_QUESTIONS} questions; this would make ${have + questions.length}.` } };
  const r = await addQuestions(c.db, t, questions);
  if (!r.ok) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "cbt.import", entity: "cbt_tests", entityId: t.id, details: { added: r.added, from: "excel" } });
  revalidatePath(`/tests/${t.id}`);
  return { ok: `${r.added} question${r.added === 1 ? "" : "s"} added.` };
}

export async function copyQuizQuestionsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const t = await myTest(c, fd.get("test_id"));
  if (!t) return NOT_YOURS;
  const list = await quizQuestionsFor(c.db, t);
  if (!list.length) return { errors: { _form: "No approved daily-quiz questions for this class and subject that aren't in the test already." } };
  const have = (await testQuestions(c.db, t, false)).length;
  const take = list.slice(0, Math.max(0, MAX_QUESTIONS - have));
  const r = await addQuestions(c.db, t, take);
  if (!r.ok) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "cbt.import", entity: "cbt_tests", entityId: t.id, details: { added: r.added, from: "quiz" } });
  revalidatePath(`/tests/${t.id}`);
  return { ok: `${r.added} question${r.added === 1 ? "" : "s"} copied from the daily quiz.` };
}

// ------------------------------------------------------------------ results

export async function resitAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  if (!c.admin) return { errors: { _form: "Only the school's admins can allow a re-sit." } };
  const t = await myTest(c, fd.get("test_id"));
  const sid = z.uuid().safeParse(fd.get("sitting_id"));
  if (!t || !sid.success) return NOT_YOURS;
  if (!(await allowResit(c.db, t, sid.data, c.user.id))) return { errors: { _form: "Couldn't allow the re-sit. Try again." } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "cbt.resit", entity: "cbt_sittings", entityId: sid.data, details: { test: t.id } });
  revalidatePath(`/tests/${t.id}`);
  return { ok: "Re-sit allowed. The student can start the test again while it's open; the first sitting is kept for the record." };
}

export async function copyToScoresAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const c = await ctx();
  const t = await myTest(c, fd.get("test_id"));
  if (!t) return NOT_YOURS;
  if (!(await schoolHas(c.db, c.user.schoolId, "results"))) return { errors: { _form: "Results aren't on for your school." } };
  const r = await copyToScores(c.db, t, { userId: c.user.id, staffId: c.rights.staffId });
  if (!r.ok) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "cbt.to_scores", entity: "cbt_tests", entityId: t.id, details: { copied: r.copied } });
  revalidatePath(`/tests/${t.id}`);
  return { ok: `${r.copied} score${r.copied === 1 ? "" : "s"} put into ${r.part}. Check them on the score sheet before submitting.` };
}
