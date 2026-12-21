"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea, type SchoolUser } from "@/lib/auth/session";
import { ROLES, isJob, isRole, jobParts, jobsFor, mayManageRole, type Job, type Role } from "@/lib/auth/roles";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { createStaffUserSchema, fieldErrors, idSchema } from "@/lib/validation";
import { addTeamMember, schoolTeam, setTitle } from "@/lib/team";
import type { ActionState } from "@/components/forms/field";

/** A job this kind of place has, and that this person may give. */
function jobAllowed(user: SchoolUser, job: Job): boolean {
  return jobsFor(user.schoolKind).includes(job) && mayManageRole(user.role, jobParts(job).role);
}
/** The form's "role" is a job: a role, or a role with a title (Principal, Head of department). */
function readJob(formData: FormData) {
  const job = String(formData.get("role") ?? "");
  return isJob(job) ? { job, ...jobParts(job) } : null;
}
const DIRECTORS_ONLY = "Only a Director can add or change a Director.";

/** School admin creates a login for a teacher (or another school admin) in their own school. */
export async function createTeamLogin(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  // school_id always comes from the session, never from the form.
  const job = readJob(formData);
  const parsed = createStaffUserSchema.safeParse({ ...Object.fromEntries(formData), role: job?.role, school_id: user.schoolId });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const input = parsed.data;
  if (!job || !jobAllowed(user, job.job)) return { errors: { role: input.role === "director" ? DIRECTORS_ONLY : "Choose a role from the list." } };

  const added = await addTeamMember(createAdminClient(), { schoolId: user.schoolId, name: input.name, email: input.email, password: input.password, role: input.role, title: job.title });
  if (!added.ok) return { errors: { [added.field]: added.error } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "user.create", entity: "users", entityId: added.id, details: { email: input.email, role: input.role, ...(job.title ? { title: job.title } : {}), existing_login: added.existing } });
  revalidatePath("/settings");
  revalidatePath("/classes");
  return { ok: added.existing
    ? `${input.email} already has a TapIn login, so they keep their own name and password. They can now switch to this role from the menu.`
    : `Login created for ${input.name}. Share the password with them privately.` };
}

const teamEditSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(2, "Enter a name.").max(120),
  current_role: z.enum(ROLES), // which of their roles here is being changed
  staff_id: idSchema.or(z.literal("")).optional(),
});

/** Changes a team member's name, role or staff profile. You can't demote yourself (so a school is never left without an admin). */
export async function updateTeamMember(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const parsed = teamEditSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { id, name, current_role: from } = parsed.data;
  const job = readJob(formData);
  if (!job) return { errors: { role: "Choose a role." } };
  const { role, title } = job;
  const staffId = parsed.data.staff_id || null;
  if (id === user.id && role !== from) return { errors: { role: "You can't change your own role. Ask another admin." } };
  if (!mayManageRole(user.role, from)) return { errors: { _form: DIRECTORS_ONLY } };
  if (!jobAllowed(user, job.job)) return { errors: { role: role === "director" ? DIRECTORS_ONLY : "Choose a role from the list." } };
  const db = createAdminClient();
  const before = (await schoolTeam(db, user.schoolId, from)).find((m) => m.id === id)?.title ?? null;
  const { data: roles } = await db.from("school_members").select("school_id, role, users(name)").eq("user_id", id);
  const mine = (roles ?? []).find((m) => m.school_id === user.schoolId && m.role === from);
  if (!mine) return { errors: { _form: "That login wasn't found." } };
  const renamed = (mine.users as unknown as { name: string }).name !== name;
  if (renamed && (roles ?? []).some((m) => m.school_id !== user.schoolId)) {
    return { errors: { name: "This login is also used at another school, so its name can't be changed here." } };
  }
  if (staffId) {
    const { data: st } = await db.from("staff").select("id").eq("id", staffId).eq("school_id", user.schoolId).maybeSingle();
    if (!st) return { errors: { staff_id: "Choose a staff member from your school." } };
  }
  // A title belongs to one role, so it comes off before the role changes and goes on after.
  if (before && role !== from && !(await setTitle(db, id, user.schoolId, from, null))) return { errors: { _form: "Could not save. Please try again." } };
  const { data: done, error } = await db.rpc("member_update", { p_user: id, p_school: user.schoolId, p_role: from, p_new_role: role, p_staff: staffId });
  if ((error || !done) && before && role !== from) await setTitle(db, id, user.schoolId, from, before);
  if (error?.message.includes("last_admin")) return { errors: { role: "A school must keep at least one admin." } };
  if (error?.message.includes("staff_already_linked")) return { errors: { staff_id: "Another login is already linked to this staff member." } };
  if (error?.code === "23505") return { errors: { role: "They already have that role here." } };
  if (error || !done) return { errors: { _form: "Could not save. Please try again." } };
  if (title !== (role === from ? before : null) && !(await setTitle(db, id, user.schoolId, role, title))) return { errors: { _form: "Could not save the job title. Please try again." } };
  if (renamed) {
    const { error: nameErr } = await db.from("users").update({ name }).eq("id", id);
    if (nameErr) return { errors: { _form: "Could not save the name. Please try again." } };
  }
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "user.update", entity: "users", entityId: id, details: { name, from, role, ...(title || before ? { title: title ?? "none" } : {}), staff_id: staffId } });
  revalidatePath("/settings");
  revalidatePath("/classes");
  return { ok: "Saved." };
}

/** Takes away one role; the login goes too if it was their only one. Not your own, and never the school's last admin. */
export async function removeTeamMember(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  const [rawId, role] = String(formData.get("id") ?? "").split(":"); // "<login>:<role>"
  const id = idSchema.safeParse(rawId);
  if (!id.success || !isRole(role)) return { errors: { _form: "Invalid login." } };
  if (id.data === user.id) return { errors: { _form: "You can't remove your own login." } };
  if (!mayManageRole(user.role, role)) return { errors: { _form: DIRECTORS_ONLY } };
  const db = createAdminClient();
  const member = (await schoolTeam(db, user.schoolId, role)).find((m) => m.id === id.data);
  if (!member) return { errors: { _form: "That login wasn't found." } };
  const { data: result, error } = await db.rpc("member_remove", { p_user: member.id, p_school: user.schoolId, p_role: role });
  if (error?.message.includes("last_admin")) return { errors: { _form: "A school must keep at least one admin." } };
  if (error || result === "missing") return { errors: { _form: "Could not remove them. Please try again." } };
  if (result === "last") {
    const { error: delErr } = await db.auth.admin.deleteUser(member.id); // the users row and the membership go with it
    if (delErr) return { errors: { _form: "Could not remove the login. Please try again." } };
  }
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "user.remove", entity: "users", entityId: member.id, details: { email: member.email, role } });
  revalidatePath("/settings");
  revalidatePath("/classes");
  return { ok: result === "last" ? `${member.name}'s login was removed.` : `${member.name} no longer has that role.` };
}
