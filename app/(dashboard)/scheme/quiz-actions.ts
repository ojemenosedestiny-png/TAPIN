"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { fieldErrors } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";
import { MAX_QUESTIONS_PER_WEEK, QUIZ_IMAGE_BYTES, QUIZ_IMAGE_TYPES, questionSchema } from "@/lib/quiz";
import { generateQuestions } from "@/lib/quiz-server";
import { RESOURCE_BUCKET, canEditScheme, schemeRights, weekById } from "@/lib/scheme-server";

const uuid = z.uuid();
const FAIL = { errors: { _form: "Could not save. Please try again." } };
const NOT_YOURS = { errors: { _form: "You can only change questions for the classes and subjects you teach." } };

/** The week, if this person may change its questions (the same people who may change its scheme). */
async function editableWeek(weekId: string) {
  const user = await requireSchoolArea("scheme");
  await requireFeature(user.schoolId, "scheme_of_work");
  await requireFeature(user.schoolId, "daily_quiz");
  if (!uuid.safeParse(weekId).success) return null;
  const db = createAdminClient();
  const week = await weekById(db, user.schoolId, weekId);
  if (!week) return null;
  const rights = await schemeRights(db, user);
  return canEditScheme(rights, week.scheme.class_id, week.scheme.subject_id) ? { user, db, week } : null;
}

async function editableQuestion(id: string) {
  if (!uuid.safeParse(id).success) return null;
  const user = await requireSchoolArea("scheme");
  const db = createAdminClient();
  const { data: q } = await db.from("quiz_questions").select("id, week_id, status, image_path").eq("id", id).eq("school_id", user.schoolId).maybeSingle();
  if (!q) return null;
  const ctx = await editableWeek(q.week_id as string);
  return ctx ? { ...ctx, q: q as { id: string; week_id: string; status: "draft" | "approved"; image_path: string | null } } : null;
}

const done = (schemeId: string) => revalidatePath(`/scheme/${schemeId}`);

export async function generateQuiz(weekId: string): Promise<ActionState> {
  const ctx = await editableWeek(weekId);
  if (!ctx) return NOT_YOURS;
  const r = await generateQuestions(ctx.db, { schoolId: ctx.user.schoolId, weekId, userId: ctx.user.id });
  if ("error" in r) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "quiz.generate", entity: "scheme_weeks", entityId: weekId, details: { week: ctx.week.week_no, drafts: r.ok } });
  done(ctx.week.scheme.id);
  return { ok: `${r.ok} draft questions added. Check each one, then approve it.` };
}

function readQuestion(fd: FormData) {
  return questionSchema.safeParse({
    kind: fd.get("kind"), body: String(fd.get("body") ?? ""), explanation: String(fd.get("explanation") ?? ""),
    options: [0, 1, 2, 3].map((i) => String(fd.get(`option${i}`) ?? "")), answer: fd.get("answer") ?? "",
  });
}

/** Adds a question (week_id) or changes one (id). A teacher's own question is approved when they tick "approve". */
export async function saveQuestion(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = readQuestion(fd);
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const approve = fd.get("approve") === "on";
  const id = String(fd.get("id") ?? "");
  const now = new Date().toISOString();
  if (id) {
    const ctx = await editableQuestion(id);
    if (!ctx) return NOT_YOURS;
    const status = approve || ctx.q.status === "approved" ? "approved" : "draft";
    const { error } = await ctx.db.from("quiz_questions").update({
      ...parsed.data, status, updated_at: now,
      ...(status === "approved" ? { approved_by: ctx.user.id, approved_at: now } : { approved_by: null, approved_at: null }),
    }).eq("id", id).eq("school_id", ctx.user.schoolId);
    if (error) return FAIL;
    await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "quiz.question_edit", entity: "quiz_questions", entityId: id, details: { week: ctx.week.week_no } });
    done(ctx.week.scheme.id);
    return { ok: "Question saved." };
  }
  const ctx = await editableWeek(String(fd.get("week_id") ?? ""));
  if (!ctx) return NOT_YOURS;
  const { count } = await ctx.db.from("quiz_questions").select("id", { count: "exact", head: true }).eq("week_id", ctx.week.id);
  if ((count ?? 0) >= MAX_QUESTIONS_PER_WEEK) return { errors: { _form: `A week can hold ${MAX_QUESTIONS_PER_WEEK} questions.` } };
  const { data, error } = await ctx.db.from("quiz_questions").insert({
    ...parsed.data, school_id: ctx.user.schoolId, week_id: ctx.week.id, source: "teacher", created_by: ctx.user.id,
    status: approve ? "approved" : "draft", ...(approve ? { approved_by: ctx.user.id, approved_at: now } : {}),
  }).select("id").single();
  if (error || !data) return FAIL;
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "quiz.question_add", entity: "quiz_questions", entityId: data.id, details: { week: ctx.week.week_no } });
  done(ctx.week.scheme.id);
  return { ok: approve ? "Question added and approved." : "Question added as a draft." };
}

/** Approves questions of one week (ids), or sends one back to draft. */
export async function setQuestionStatus(weekId: string, ids: string[], to: "approved" | "draft"): Promise<ActionState> {
  const ctx = await editableWeek(weekId);
  if (!ctx || !ids.length || ids.length > MAX_QUESTIONS_PER_WEEK || !ids.every((i) => uuid.safeParse(i).success)) return NOT_YOURS;
  const now = new Date().toISOString();
  const { data, error } = await ctx.db.from("quiz_questions").update(
    to === "approved" ? { status: "approved", approved_by: ctx.user.id, approved_at: now, updated_at: now } : { status: "draft", approved_by: null, approved_at: null, updated_at: now },
  ).eq("week_id", weekId).eq("school_id", ctx.user.schoolId).in("id", ids).select("id");
  if (error) return FAIL;
  if (to === "approved") await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "quiz.approve", entity: "scheme_weeks", entityId: weekId, details: { week: ctx.week.week_no, questions: data?.length ?? 0 } });
  done(ctx.week.scheme.id);
  return { ok: to === "approved" ? `${data?.length ?? 0} approved.` : "Back to draft: it won't be sent until approved again." };
}

export async function deleteQuestion(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await editableQuestion(String(fd.get("id") ?? ""));
  if (!ctx) return NOT_YOURS;
  const { error } = await ctx.db.from("quiz_questions").delete().eq("id", ctx.q.id).eq("school_id", ctx.user.schoolId);
  if (error) return FAIL;
  if (ctx.q.image_path) await ctx.db.storage.from(RESOURCE_BUCKET).remove([ctx.q.image_path]);
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "quiz.question_delete", entity: "quiz_questions", entityId: ctx.q.id, details: { week: ctx.week.week_no } });
  done(ctx.week.scheme.id);
  return { ok: "Question deleted." };
}

// ------------------------------------------------------------------ a picture for a question

const imageType = (name: string) => QUIZ_IMAGE_TYPES[name.toLowerCase().split(".").pop() ?? ""] ?? null;

export async function startQuizImage(questionId: string, fileName: string, size: number): Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }> {
  const ctx = await editableQuestion(questionId);
  if (!ctx) return { ok: false, error: NOT_YOURS.errors._form };
  if (!imageType(fileName)) return { ok: false, error: "Use a JPG, PNG or WebP picture." };
  if (!Number.isFinite(size) || size <= 0 || size > QUIZ_IMAGE_BYTES) return { ok: false, error: "Pictures can be up to 3 MB." };
  const ext = fileName.toLowerCase().split(".").pop();
  const path = `${ctx.user.schoolId}/quiz/${ctx.q.week_id}/${randomUUID()}.${ext}`;
  const { data, error } = await ctx.db.storage.from(RESOURCE_BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: "Could not start the upload. Please try again." };
  return { ok: true, path: data.path, token: data.token };
}

export async function finishQuizImage(questionId: string, path: string): Promise<ActionState> {
  const ctx = await editableQuestion(questionId);
  if (!ctx) return NOT_YOURS;
  if (!path.startsWith(`${ctx.user.schoolId}/quiz/${ctx.q.week_id}/`) || path.includes("..")) return FAIL;
  const { data: info } = await ctx.db.storage.from(RESOURCE_BUCKET).info(path);
  if (!info) return { errors: { _form: "The picture didn't arrive. Please try again." } };
  const { error } = await ctx.db.from("quiz_questions").update({ image_path: path, updated_at: new Date().toISOString() }).eq("id", ctx.q.id).eq("school_id", ctx.user.schoolId);
  if (error) { await ctx.db.storage.from(RESOURCE_BUCKET).remove([path]); return FAIL; }
  if (ctx.q.image_path) await ctx.db.storage.from(RESOURCE_BUCKET).remove([ctx.q.image_path]);
  done(ctx.week.scheme.id);
  return { ok: "Picture added." };
}

export async function removeQuizImage(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await editableQuestion(String(fd.get("id") ?? ""));
  if (!ctx || !ctx.q.image_path) return NOT_YOURS;
  await ctx.db.from("quiz_questions").update({ image_path: null, updated_at: new Date().toISOString() }).eq("id", ctx.q.id).eq("school_id", ctx.user.schoolId);
  await ctx.db.storage.from(RESOURCE_BUCKET).remove([ctx.q.image_path]);
  done(ctx.week.scheme.id);
  return { ok: "Picture removed." };
}

