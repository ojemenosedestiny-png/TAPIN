"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea, type SchoolUser } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { releaseQuiz } from "@/lib/quiz-server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ActionState } from "@/components/forms/field";
import { endLessonById } from "@/lib/class-reader-server";
import { myStaffId, pingLesson } from "@/lib/lesson-loop-server";

const uuid = z.uuid();
const coverage = z.enum(["full", "partial", "none"]);
const FAIL: ActionState = { errors: { _form: "That didn't work. Please try again." } };
type Db = ReturnType<typeof createAdminClient>;

async function mine(lessonId: string): Promise<{ user: SchoolUser; db: Db; staffId: string; lesson: { id: string; classroom_id: string | null; scheme_week_id: string | null } } | null> {
  const user = await requireSchoolArea("lesson");
  await requireFeature(user.schoolId, "lesson_loop");
  if (!uuid.safeParse(lessonId).success) return null;
  const db = createAdminClient();
  const staffId = await myStaffId(db, user);
  if (!staffId) return null;
  const { data } = await db.from("lessons").select("id, classroom_id, scheme_week_id").eq("id", lessonId).eq("school_id", user.schoolId).eq("staff_id", staffId).eq("status", "open").maybeSingle();
  return data ? { user, db, staffId, lesson: data as { id: string; classroom_id: string | null; scheme_week_id: string | null } } : null;
}

const controlSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("slide"), slide: z.number().int().min(0).max(200) }),
  z.object({ kind: z.literal("blank"), blank: z.boolean() }),
  z.object({ kind: z.literal("resource"), resourceId: uuid.nullable() }),
]);

/** Next or previous slide, a resource on the board (or back to the slides), or a blank screen. Only the lesson's own teacher. */
export async function controlBoard(lessonId: string, input: z.input<typeof controlSchema>): Promise<ActionState> {
  const m = await mine(lessonId);
  const parsed = controlSchema.safeParse(input);
  if (!m || !parsed.success) return FAIL;
  if (!m.lesson.classroom_id) return { errors: { _form: "This lesson has no classroom board. Set the class's home room on the Devices page." } };
  const v = parsed.data;
  if (v.kind === "resource" && v.resourceId) {
    const { data: r } = await m.db.from("scheme_resources").select("id").eq("id", v.resourceId).eq("week_id", m.lesson.scheme_week_id ?? "00000000-0000-0000-0000-000000000000").maybeSingle();
    if (!r) return FAIL;
  }
  const patch = v.kind === "slide" ? { slide: v.slide, resource_id: null } : v.kind === "blank" ? { blank: v.blank } : { resource_id: v.resourceId, blank: false };
  const { data, error } = await m.db.from("board_state").update({ ...patch, updated_at: new Date().toISOString() })
    .eq("classroom_id", m.lesson.classroom_id).eq("lesson_id", m.lesson.id).select("classroom_id");
  if (error) return FAIL;
  if (!data?.length) return { errors: { _form: "Another lesson is on this room's board now." } };
  await pingLesson(m.db, { classroomId: m.lesson.classroom_id, staffId: null });
  return { ok: "Done." };
}

export async function endMyLesson(lessonId: string, input: { coverage: string; note?: string | null }): Promise<ActionState> {
  const m = await mine(lessonId);
  const c = coverage.safeParse(input.coverage);
  if (!m || !c.success) return FAIL;
  const ok = await endLessonById(m.db, { schoolId: m.user.schoolId, lessonId, staffId: m.staffId, coverage: c.data, coverageNote: input.note?.slice(0, 300) ?? null });
  if (!ok) return FAIL;
  revalidatePath("/lesson");
  return { ok: "Lesson ended." };
}

/** How much of the topic a finished lesson covered (asked when it was closed for the teacher, or they forgot). */
export async function rateLesson(lessonId: string, input: { coverage: string; note?: string | null }): Promise<ActionState> {
  const user = await requireSchoolArea("lesson");
  await requireFeature(user.schoolId, "lesson_loop");
  const c = coverage.safeParse(input.coverage);
  if (!uuid.safeParse(lessonId).success || !c.success) return FAIL;
  const db = createAdminClient();
  const staffId = await myStaffId(db, user);
  if (!staffId) return FAIL;
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  const note = input.note?.replace(/\s+/g, " ").trim().slice(0, 300) || null;
  const { data, error } = await db.from("lessons").update({ coverage: c.data, coverage_note: note })
    .eq("id", lessonId).eq("school_id", user.schoolId).eq("staff_id", staffId).neq("status", "open").gte("date", since).select("id");
  if (error || !data?.length) return FAIL;
  if (c.data !== "none") await releaseQuiz(db, lessonId);
  revalidatePath("/lesson");
  return { ok: "Saved." };
}
