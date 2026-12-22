"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import type { ActionState } from "@/components/forms/field";
import { parseCloseTime } from "@/lib/quiz";
import { canSeeQuiz } from "./access";

const uuid = z.uuid();
const FAIL = { errors: { _form: "Could not save. Please try again." } };

/** Sends an open quiz to students of the class who didn't get it (absent from the lesson): all of them, or those ticked. */
export async function sendToMore(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("quiz");
  await requireFeature(user.schoolId, "daily_quiz");
  const quizId = String(fd.get("quiz_id") ?? "");
  const picked = fd.getAll("student").map(String).filter((s) => uuid.safeParse(s).success);
  if (!uuid.safeParse(quizId).success) return FAIL;
  const db = createAdminClient();
  const { data: q } = await db.from("quizzes").select("id, school_id, staff_id, class_id, subject_id, closes_at").eq("id", quizId).eq("school_id", user.schoolId).maybeSingle();
  if (!q || !(await canSeeQuiz(db, user, q))) return { errors: { _form: "You can only send quizzes from your own lessons." } };
  if (new Date(q.closes_at as string) <= new Date()) return { errors: { _form: "This quiz has closed." } };
  if (!picked.length) return { errors: { _form: "Tick the students to send it to." } };
  const { data: n, error } = await db.rpc("quiz_add_students", { p_quiz: quizId, p_students: picked });
  if (error) return FAIL;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "quiz.send_more", entity: "quizzes", entityId: quizId, details: { students: n ?? 0 } });
  revalidatePath(`/quiz/${quizId}`);
  return { ok: n ? `Sent to ${n} more student${n === 1 ? "" : "s"}.` : "They already have it." };
}

const settingsSchema = z.object({ closes_at: z.string(), parents_see: z.enum(["on"]).optional() });

export async function saveQuizSettings(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("quiz");
  await requireFeature(user.schoolId, "daily_quiz");
  if (!isAdminRole(user.role)) return { errors: { _form: "Only school admins can change this." } };
  const p = settingsSchema.safeParse(Object.fromEntries(fd));
  const close = p.success ? parseCloseTime(p.data.closes_at) : null;
  if (!p.success || !close) return { errors: { closes_at: "Pick a time, e.g. 21:00." } };
  if (close < "12:00") return { errors: { closes_at: "Pick a time after midday: quizzes go out after lessons." } };
  const db = createAdminClient();
  const { error } = await db.from("quiz_settings").upsert({ school_id: user.schoolId, closes_at: close, parents_see: p.data.parents_see === "on", updated_at: new Date().toISOString() });
  if (error) return FAIL;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "quiz.settings", entity: "quiz_settings", entityId: user.schoolId, details: { closes_at: close, parents_see: p.data.parents_see === "on" } });
  revalidatePath("/quiz");
  return { ok: "Saved." };
}
