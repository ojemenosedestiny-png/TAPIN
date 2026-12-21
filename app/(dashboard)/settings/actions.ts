"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea, type SchoolUser } from "@/lib/auth/session";
import { ROLES, isJob, isRole, jobParts, jobsFor, mayManageRole, roleLabel, type Job, type Role } from "@/lib/auth/roles";
import { pickRole } from "@/lib/auth/sign-in-pages";
import { deliverInvite, inviteTemplateReady, linkStates, type Delivery } from "@/lib/invite-send";
import { unusedPassword, type Invite } from "@/lib/invites";
import { normaliseNgPhone } from "@/lib/phone";
import { personSchema } from "@/lib/school-schema";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { fieldErrors, idSchema } from "@/lib/validation";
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

/** A team form's answer: a link to send by hand, when TapIn couldn't send it by WhatsApp. */
export type TeamState = ActionState & { invite?: Invite };

/** Says how a link went, and hands over the link when it is for the admin to send. */
function linkResult(d: Delivery, name: string, lead = ""): TeamState {
  const start = lead ? `${lead} ` : "";
  if (d.status === "sent") return { ok: `${start}${name}'s link was sent to them by WhatsApp.` };
  if (d.status === "share") return { ok: `${start}Send ${name} the link below.`, invite: d.invite };
  if (d.status === "signed_in") return { errors: { _form: `${name} has already signed in. They can use Forgot password on the sign-in page.` } };
  return { errors: { _form: `${start}The link wasn't made. Press New link next to their name.`.trim() } };
}

/**
 * School admin adds someone to the team. Nobody types a password for them: they get a personal link (by WhatsApp when
 * TapIn can send it) and choose their own.
 */
export async function createTeamLogin(_prev: TeamState, formData: FormData): Promise<TeamState> {
  const user = await requireSchoolArea("settings");
  const job = readJob(formData);
  const parsed = personSchema.safeParse({ name: formData.get("name") ?? "", email: formData.get("email") ?? "", phone: formData.get("phone") ?? "" });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const input = parsed.data;
  if (!job || !jobAllowed(user, job.job)) return { errors: { role: job?.role === "director" ? DIRECTORS_ONLY : "Choose a role from the list." } };

  const db = createAdminClient();
  // school_id always comes from the session, never from the form.
  const added = await addTeamMember(db, { schoolId: user.schoolId, name: input.name, email: input.email, password: unusedPassword(), role: job.role, title: job.title });
  if (!added.ok) return { errors: { [added.field]: added.error } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "user.create", entity: "users", entityId: added.id, details: { email: input.email, role: job.role, ...(job.title ? { title: job.title } : {}), existing_login: added.existing } });
  revalidatePath("/settings");
  revalidatePath("/classes");
  if (added.existing) return { ok: `${input.email} already has a TapIn login, so they keep their own name and password. They can now switch to this role from the menu.` };
  const d = await deliverInvite(db, { userId: added.id, name: input.name, schoolId: user.schoolId, school: user.schoolName ?? "your school", role: roleLabel(job.role, user.schoolKind, job.title), phone: input.phone, actorId: user.id });
  return linkResult(d, input.name, `Login made for ${input.name}.`);
}

/** Their WhatsApp number: the one typed now, else the last link's, else their staff record's. */
async function phoneFor(db: ReturnType<typeof createAdminClient>, typed: string | null, last: string | null, staffId: string | null) {
  if (typed || last) return typed ?? last;
  if (!staffId) return null;
  const { data } = await db.from("staff").select("phone").eq("id", staffId).maybeSingle();
  return normaliseNgPhone(String(data?.phone ?? "")) ?? null;
}

/** A fresh personal link for someone on the team who hasn't signed in yet. Any earlier link stops working. */
export async function newTeamLink(_prev: TeamState, formData: FormData): Promise<TeamState> {
  const user = await requireSchoolArea("settings");
  const [rawId, role] = String(formData.get("id") ?? "").split(":"); // "<login>:<role>"
  const id = idSchema.safeParse(rawId);
  const typed = String(formData.get("phone") ?? "").trim();
  const phone = typed ? normaliseNgPhone(typed) : null;
  if (typed && !phone) return { errors: { phone: "Enter a Nigerian number, e.g. 0803 123 4567." } };
  if (!id.success || !isRole(role)) return { errors: { _form: "Invalid login." } };
  if (!mayManageRole(user.role, role)) return { errors: { _form: DIRECTORS_ONLY } };
  const db = createAdminClient();
  const member = (await schoolTeam(db, user.schoolId, role)).find((m) => m.id === id.data);
  if (!member) return { errors: { _form: "That login wasn't found." } };
  const state = (await linkStates(db, user.schoolId, [member.id])).get(member.id);
  const d = await deliverInvite(db, {
    userId: member.id, name: member.name, schoolId: user.schoolId, school: user.schoolName ?? "your school", role: roleLabel(member.role, user.schoolKind, member.title),
    phone: await phoneFor(db, phone, state?.phone ?? null, member.staff_id), actorId: user.id,
  });
  revalidatePath("/settings");
  return linkResult(d, member.name);
}

/** Sends a link by WhatsApp to everyone on the team who hasn't signed in and has no working link. */
export async function sendTeamLinks(_prev: TeamState, _fd: FormData): Promise<TeamState> {
  const user = await requireSchoolArea("settings");
  if (!inviteTemplateReady()) return { errors: { _form: "TapIn can't send links by WhatsApp yet. Use New link next to each person to get their link." } };
  const db = createAdminClient();
  const everyone = (await schoolTeam(db, user.schoolId)).filter((m) => mayManageRole(user.role, m.role));
  const people = [...new Set(everyone.map((m) => m.id))].map((id) => pickRole(everyone.filter((m) => m.id === id))!);
  const states = await linkStates(db, user.schoolId, people.map((p) => p.id));
  let sent = 0, waiting = 0, noPhone = 0, failed = 0;
  for (const p of people.slice(0, 200)) {
    const st = states.get(p.id);
    if (!st || st.state === "active") continue;
    if (st.state === "invited") { waiting++; continue; }
    const phone = await phoneFor(db, null, st.phone, p.staff_id);
    if (!phone) { noPhone++; continue; }
    const d = await deliverInvite(db, { userId: p.id, name: p.name, schoolId: user.schoolId, school: user.schoolName ?? "your school", role: roleLabel(p.role, user.schoolKind, p.title), phone, actorId: user.id });
    if (d.status === "sent") sent++; else if (d.status !== "signed_in") failed++;
  }
  revalidatePath("/settings");
  const parts = [
    sent ? `Sent ${sent} link${sent === 1 ? "" : "s"} by WhatsApp.` : "No links needed sending.",
    waiting ? `${waiting} already ha${waiting === 1 ? "s a link that still works" : "ve links that still work"}.` : "",
    noPhone ? `${noPhone} ha${noPhone === 1 ? "s" : "ve"} no WhatsApp number: use New link next to their name.` : "",
    failed ? `${failed} couldn't be sent: use New link next to their name.` : "",
  ];
  return { ok: parts.filter(Boolean).join(" ") };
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
