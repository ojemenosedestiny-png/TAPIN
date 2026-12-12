"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { idSchema } from "@/lib/validation";
import { declineNote, sendNote } from "@/lib/teacher-notes-server";
import type { ActionState } from "@/components/forms/field";

const sendForm = z.object({
  id: idSchema,
  message: z.string().trim().min(5, "The message is too short.").max(600, "Keep it under 600 characters."),
});
const declineForm = z.object({ id: idSchema, reason: z.string().trim().max(200, "Keep it under 200 characters.").optional() });

/** An admin approves a teacher's note (after any edits) and it goes to the child's parents. */
export async function approveNote(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("notes");
  await requireFeature(user.schoolId, "teacher_notes");
  const parsed = sendForm.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: { message: parsed.error.issues[0]?.message ?? "Check the message." } };
  const r = await sendNote(createAdminClient(), { schoolId: user.schoolId, noteId: parsed.data.id, userId: user.id, message: parsed.data.message });
  if (!r.ok) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "teacher_note.send", entity: "teacher_notes", entityId: parsed.data.id, details: { guardians: r.guardians } });
  revalidatePath("/notes");
  return { ok: r.guardians ? `Sent to ${r.guardians} parent${r.guardians === 1 ? "" : "s"}.` : "Approved, but this child has no parent number on file." };
}

export async function rejectNote(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("notes");
  await requireFeature(user.schoolId, "teacher_notes");
  const parsed = declineForm.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: { reason: parsed.error.issues[0]?.message ?? "Check the reason." } };
  const ok = await declineNote(createAdminClient(), { schoolId: user.schoolId, noteId: parsed.data.id, userId: user.id, reason: parsed.data.reason || null });
  if (!ok) return { errors: { _form: "This note has already been dealt with." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "teacher_note.decline", entity: "teacher_notes", entityId: parsed.data.id, details: { reason: parsed.data.reason ?? null } });
  revalidatePath("/notes");
  return { ok: "Declined. The teacher has been told." };
}
