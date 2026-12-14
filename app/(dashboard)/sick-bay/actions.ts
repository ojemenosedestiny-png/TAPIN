"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { idSchema } from "@/lib/validation";
import { localDate } from "@/lib/time";
import { closeSickBayVisit, noteSickBayVisit, openSickBayVisit } from "@/lib/sick-bay-server";
import type { ActionState } from "@/components/forms/field";

const note = z.string().trim().max(300, "Keep the note under 300 characters.");
const closeForm = z.object({ id: idSchema, outcome: z.enum(["back_to_class", "home", "other"]), note: note.optional() });
const noteForm = z.object({ id: idSchema, note });
const addForm = z.object({ student_id: idSchema });

async function guard() {
  const user = await requireSchoolArea("sick-bay");
  await requireFeature(user.schoolId, "class_mode");
  return user;
}

/** The nurse sends a child back to class, home, or elsewhere, with an optional note. */
export async function closeVisit(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await guard();
  const parsed = closeForm.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: { note: parsed.error.issues[0]?.message ?? "Check the note." } };
  const ok = await closeSickBayVisit(createAdminClient(), {
    schoolId: user.schoolId, visitId: parsed.data.id, outcome: parsed.data.outcome, userId: user.id,
    ...(parsed.data.note !== undefined ? { note: parsed.data.note } : {}),
  });
  if (!ok) return { errors: { _form: "This visit has already ended." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "sick_bay.close", entity: "sick_bay_visits", entityId: parsed.data.id, details: { outcome: parsed.data.outcome } });
  revalidatePath("/sick-bay");
  return { ok: parsed.data.outcome === "back_to_class" ? "Back to class." : parsed.data.outcome === "home" ? "Marked as going home. They still leave through the gate." : "Visit ended." };
}

/** The nurse's note on a visit ("headache, rested 20 min"). */
export async function saveVisitNote(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await guard();
  const parsed = noteForm.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: { note: parsed.error.issues[0]?.message ?? "Check the note." } };
  const ok = await noteSickBayVisit(createAdminClient(), user.schoolId, parsed.data.id, parsed.data.note, user.id);
  if (!ok) return { errors: { _form: "Couldn't find that visit." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "sick_bay.note", entity: "sick_bay_visits", entityId: parsed.data.id });
  revalidatePath("/sick-bay");
  return { ok: "Note saved." };
}

/** A child who came to the sick bay without tapping out of class (at break, or brought by someone). */
export async function addVisit(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await guard();
  const parsed = addForm.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: { student_id: "Choose a child." } };
  const db = createAdminClient();
  const [{ data: st }, { data: school }] = await Promise.all([
    db.from("students").select("id, class_id").eq("id", parsed.data.student_id).eq("school_id", user.schoolId).eq("status", "active").maybeSingle(),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
  ]);
  if (!st || !school) return { errors: { student_id: "Choose a child." } };
  const now = new Date();
  const id = await openSickBayVisit(db, { schoolId: user.schoolId, studentId: st.id as string, classId: (st.class_id as string | null) ?? null, from: "nurse", tapId: null, date: localDate(now, school.timezone as string), at: now });
  if (!id) return { errors: { student_id: "This child is already in the sick bay." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "sick_bay.add", entity: "sick_bay_visits", entityId: id });
  revalidatePath("/sick-bay");
  return { ok: "Added to the sick bay." };
}
