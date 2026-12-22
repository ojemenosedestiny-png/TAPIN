"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { fieldErrors } from "@/lib/validation";
import { zonedInstant } from "@/lib/lesson-loop";
import { assignmentSchema, canTeach, markSchema, teacherFilePrefix } from "@/lib/assignments";
import { assignmentById, createAssignment, markSubmission, parseUploaded, removeAssignment, startFileUpload } from "@/lib/assignments-server";
import { teachRights } from "@/lib/teach-server";
import type { ActionState } from "@/components/forms/field";

async function teacher() {
  const user = await requireSchoolArea("teach");
  await requireFeature(user.schoolId, "teacher_portal");
  const db = createAdminClient();
  return { user, db, rights: await teachRights(db, user) };
}

const NOT_YOURS = { errors: { _form: "You can only do this for the classes and subjects you teach." } };

/** Step 1 of attaching a file to a new assignment: a one-time upload link inside this teacher's own folder. */
export async function startTeacherUpload(name: string, size: number) {
  const { user, db } = await teacher();
  if (!(await checkRateLimitShared(`assign-upload:${user.id}`, { max: 60, windowMs: 60 * 60_000 })).ok) return { ok: false as const, error: "Too many uploads in an hour. Please wait a little." };
  return startFileUpload(db, teacherFilePrefix(user.schoolId, user.id), String(name).slice(0, 200), Number(size));
}

export async function setAssignment(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, rights } = await teacher();
  const parsed = assignmentSchema.safeParse({
    class_id: fd.get("class_id"), subject_id: fd.get("subject_id"), title: String(fd.get("title") ?? ""), instructions: String(fd.get("instructions") ?? ""),
    due_date: String(fd.get("due_date") ?? ""), due_time: String(fd.get("due_time") ?? ""), max_mark: String(fd.get("max_mark") ?? ""),
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const v = parsed.data;
  if (!canTeach(rights, v.class_id, v.subject_id)) return NOT_YOURS;
  const files = parseUploaded(fd.get("files"), teacherFilePrefix(user.schoolId, user.id));
  if (!files) return { errors: { _form: "One of the files couldn't be used. Remove it and add it again." } };
  const [{ data: cls }, { data: subj }, { data: school }] = await Promise.all([
    db.from("classes").select("id").eq("id", v.class_id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("subjects").select("id").eq("id", v.subject_id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
  ]);
  if (!cls || !subj) return NOT_YOURS;
  const dueAt = zonedInstant(v.due_date, v.due_time, school?.timezone ?? "Africa/Lagos");
  if (dueAt.getTime() < Date.now() - 60_000) return { errors: { due_date: "Choose a time that hasn't passed." } };
  if (dueAt.getTime() > Date.now() + 366 * 86_400_000) return { errors: { due_date: "Choose a date within a year." } };
  if (!(await checkRateLimitShared(`assign-set:${user.id}`, { max: 40, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many assignments in an hour. Please wait a little." } };
  const id = await createAssignment(db, {
    schoolId: user.schoolId, userId: user.id, staffId: rights.staffId, classId: v.class_id, subjectId: v.subject_id,
    title: v.title, instructions: v.instructions, dueAt, maxMark: v.max_mark, files,
  });
  if (!id) return { errors: { _form: "Couldn't save the assignment. If you added files, check they finished uploading, then try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "assignment.set", entity: "assignments", entityId: id, details: { files: files.length } });
  revalidatePath(`/teach/class/${v.class_id}`);
  redirect(`/teach/assignment/${id}`);
}

export async function markWork(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, rights } = await teacher();
  const aid = z.uuid().safeParse(fd.get("assignment_id"));
  if (!aid.success) return { errors: { _form: "Invalid request." } };
  const a = await assignmentById(db, user.schoolId, aid.data);
  if (!a || !canTeach(rights, a.class_id, a.subject_id)) return NOT_YOURS;
  const parsed = markSchema(a.max_mark).safeParse({ submission_id: fd.get("submission_id"), mark: String(fd.get("mark") ?? ""), feedback: String(fd.get("feedback") ?? "") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  if (!(await markSubmission(db, { schoolId: user.schoolId, assignmentId: a.id, submissionId: parsed.data.submission_id, userId: user.id, mark: parsed.data.mark, feedback: parsed.data.feedback }))) {
    return { errors: { _form: "Couldn't save the mark. Try again." } };
  }
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "assignment.mark", entity: "assignment_submissions", entityId: parsed.data.submission_id, details: {} });
  revalidatePath(`/teach/assignment/${a.id}`);
  return { ok: "Marked. The student can see it now." };
}

export async function removeAssignmentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, rights } = await teacher();
  const id = z.uuid().safeParse(fd.get("id"));
  if (!id.success) return { errors: { _form: "Invalid request." } };
  const a = await assignmentById(db, user.schoolId, id.data);
  if (!a || !canTeach(rights, a.class_id, a.subject_id)) return NOT_YOURS;
  if (!(await removeAssignment(db, user.schoolId, a.id))) return { errors: { _form: "Couldn't remove it." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "assignment.remove", entity: "assignments", entityId: a.id, details: {} });
  revalidatePath(`/teach/class/${a.class_id}`);
  return { ok: "Assignment removed." };
}
