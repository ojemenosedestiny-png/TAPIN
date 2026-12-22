"use server";

import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolTeam } from "@/lib/team";
import { writeAudit } from "@/lib/audit";
import { classSchema, fieldErrors, idSchema } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";

async function teacherBelongsToSchool(teacherId: string | null, schoolId: string) {
  if (!teacherId) return true;
  return (await schoolTeam(createAdminClient(), schoolId, "teacher")).some((t) => t.id === teacherId);
}

export async function saveClass(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("classes");
  const id = formData.get("id");
  const parsed = classSchema.safeParse({ name: formData.get("name"), class_teacher_id: formData.get("class_teacher_id") || undefined });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };

  const supabase = await createClient();
  if (!(await teacherBelongsToSchool(parsed.data.class_teacher_id, user.schoolId))) {
    return { errors: { class_teacher_id: "Choose a teacher from your school." } };
  }

  const isEdit = typeof id === "string" && id.length > 0;
  if (isEdit && !idSchema.safeParse(id).success) return { errors: { _form: "Invalid class." } };

  const query = isEdit
    ? supabase.from("classes").update(parsed.data).eq("id", id).select("id, name").single()
    : supabase.from("classes").insert({ ...parsed.data, school_id: user.schoolId }).select("id, name").single();
  const { data, error } = await query;
  if (error) {
    if (error.code === "23505") return { errors: { name: `There is already a class called ${parsed.data.name}.` } };
    return { errors: { _form: "Could not save the class. Please try again." } };
  }

  await writeAudit({
    schoolId: user.schoolId, actorId: user.id, action: isEdit ? "class.update" : "class.create", entity: "classes", entityId: data.id,
    details: parsed.data,
  });
  revalidatePath("/classes");
  return { ok: isEdit ? `${data.name} updated.` : `${data.name} created.` };
}

export async function deleteClass(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("classes");
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { errors: { _form: "Invalid class." } };

  const supabase = await createClient();
  const { count } = await supabase.from("students").select("id", { count: "exact", head: true }).eq("class_id", id.data);
  if (count) return { errors: { _form: `Move the ${count} student${count === 1 ? "" : "s"} in this class to another class first.` } };

  const { data, error } = await supabase.from("classes").delete().eq("id", id.data).select("name").maybeSingle();
  if (error || !data) return { errors: { _form: "Could not delete the class." } };

  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "class.delete", entity: "classes", entityId: id.data, details: { name: data.name } });
  revalidatePath("/classes");
  return { ok: `${data.name} deleted.` };
}

/** Younger classes: students sign in on a school laptop by tapping their card instead of typing a password. */
export async function setCardSignIn(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("classes");
  if (!isAdminRole(user.role)) return { errors: { _form: "Only school admins can change this." } };
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { errors: { _form: "Invalid class." } };
  const on = formData.get("on") === "1";
  const supabase = await createClient();
  const { data, error } = await supabase.from("classes").update({ card_sign_in: on }).eq("id", id.data).select("name").maybeSingle(); // RLS: own school
  if (error || !data) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "class.card_sign_in", entity: "classes", entityId: id.data, details: { on } });
  revalidatePath("/classes");
  return { ok: on ? `${data.name} can sign in by tapping their card.` : `${data.name} signs in with a password.` };
}
