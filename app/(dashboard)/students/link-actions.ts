"use server";

import { revalidatePath } from "next/cache";
import { isAdminRole } from "@/lib/auth/roles";
import { requireSchoolArea } from "@/lib/auth/session";
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { idSchema } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";
import {
  deliverParentInvite, deliverStudentInvite, ensureStudentLogin, familyTemplateReady, parentLinkStates, setStudentPassword, studentPasswordProblem,
  type FamilyDelivery, type FamilyLink,
} from "@/lib/family-invites";

export type FamilyLinkState = ActionState & { invite?: FamilyLink };

const NOT_YOURS = "You can only do this for students in your own classes.";

function result(d: FamilyDelivery, name: string): FamilyLinkState {
  if (d.status === "sent") return { ok: `Link sent to ${name} on WhatsApp.` };
  if (d.status === "share") return { ok: `Link ready. Send it to ${name} from your WhatsApp.`, invite: d.invite };
  return { errors: { _form: "Could not make the link. Try again." } };
}

/** The student, read as the signed-in person (so a teacher only finds their own classes), and whether they may act. */
async function studentFor(studentId: string) {
  const user = await requireSchoolArea("students");
  const supabase = await createClient();
  const { data: s } = await supabase.from("students").select("id, first_name, class_id, login_id, status").eq("id", studentId).maybeSingle();
  if (!s || s.status !== "active") return { user, s: null, may: false };
  if (isAdminRole(user.role)) return { user, s, may: true };
  if (user.role !== "teacher" || !s.class_id) return { user, s, may: false };
  const { data: teaches } = await supabase.rpc("teaches_class", { target_class: s.class_id });
  return { user, s, may: teaches === true };
}

/** One of the student's parents, as the school has them on file. */
async function guardianOf(studentId: string, guardianId: string) {
  const { data } = await createAdminClient().from("student_guardians").select("guardians(id, name, phone)")
    .eq("student_id", studentId).eq("guardian_id", guardianId).maybeSingle();
  return (data?.guardians as unknown as { id: string; name: string; phone: string } | null) ?? null;
}

async function schoolName(schoolId: string) {
  const { data } = await createAdminClient().from("schools").select("name").eq("id", schoolId).maybeSingle();
  return data?.name ?? "your school";
}

/** A parent's own link (school admins). It opens their parent sign-in; their WhatsApp code still proves it's them. */
export async function sendParentLink(_prev: FamilyLinkState, fd: FormData): Promise<FamilyLinkState> {
  const sid = idSchema.safeParse(fd.get("student_id"));
  const gid = idSchema.safeParse(fd.get("guardian_id"));
  if (!sid.success || !gid.success) return { errors: { _form: "Invalid request." } };
  const { user, s } = await studentFor(sid.data);
  if (!s || !isAdminRole(user.role)) return { errors: { _form: "Only school admins can send parent links." } };
  const g = await guardianOf(s.id, gid.data);
  if (!g) return { errors: { _form: "That parent is not on this student's record." } };
  const d = await deliverParentInvite(createAdminClient(), {
    guardianId: g.id, parentName: g.name, childFirst: s.first_name, schoolId: user.schoolId, school: await schoolName(user.schoolId), phone: g.phone, actorId: user.id,
  });
  revalidatePath("/students");
  return result(d, g.name);
}

/** The student's login link, sent to one of their parents, who chooses the password with the child. */
export async function sendStudentLink(_prev: FamilyLinkState, fd: FormData): Promise<FamilyLinkState> {
  const sid = idSchema.safeParse(fd.get("student_id"));
  const gid = idSchema.safeParse(fd.get("guardian_id"));
  if (!sid.success || !gid.success) return { errors: { _form: "Choose which parent gets the link." } };
  const { user, s, may } = await studentFor(sid.data);
  if (!s || !may) return { errors: { _form: NOT_YOURS } };
  const g = await guardianOf(s.id, gid.data);
  if (!g) return { errors: { _form: "That parent is not on this student's record." } };
  const d = await deliverStudentInvite(createAdminClient(), {
    studentId: s.id, parentName: g.name, childFirst: s.first_name, schoolId: user.schoolId, school: await schoolName(user.schoolId), phone: g.phone, actorId: user.id,
  });
  revalidatePath("/students");
  return result(d, g.name);
}

/** A teacher (own classes) or an admin sets or resets a student's password, e.g. when they forget it in class. */
export async function resetStudentPassword(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const sid = idSchema.safeParse(fd.get("student_id"));
  if (!sid.success) return { errors: { _form: "Invalid student." } };
  const password = String(fd.get("password") ?? "");
  const problem = studentPasswordProblem(password);
  if (problem) return { errors: { password: problem } };
  const { user, s, may } = await studentFor(sid.data);
  if (!s || !may) return { errors: { _form: NOT_YOURS } };
  const db = createAdminClient();
  const loginId = await ensureStudentLogin(db, { id: s.id, login_id: s.login_id });
  if (!loginId || !(await setStudentPassword(db, loginId, password))) return { errors: { _form: "Could not save the password. Try a different one." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "student.password", entity: "students", entityId: s.id });
  revalidatePath("/students");
  return { ok: `Password saved. Tell ${s.first_name} in person, not in a group chat.` };
}

/** "Send parent links" for a class: every parent who hasn't signed in and has no link waiting. Needs the template. */
export async function sendClassParentLinks(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("students");
  if (!isAdminRole(user.role)) return { errors: { _form: "Only school admins can send parent links." } };
  if (!familyTemplateReady("parent_invite")) return { errors: { _form: "Sending many links at once needs the parent link WhatsApp template. Until then, send them one by one from each student's page." } };
  const classId = idSchema.safeParse(fd.get("class_id"));
  if (!classId.success) return { errors: { _form: "Choose a class." } };
  const supabase = await createClient();
  const { data: rows } = await supabase.from("students").select("id, first_name, student_guardians(guardians(id, name, phone))")
    .eq("class_id", classId.data).eq("status", "active").limit(200);
  const pairs = new Map<string, { g: { id: string; name: string; phone: string }; child: string }>();
  for (const r of rows ?? []) {
    for (const sg of (r.student_guardians ?? []) as unknown as { guardians: { id: string; name: string; phone: string } | null }[]) {
      if (sg.guardians && !pairs.has(sg.guardians.id)) pairs.set(sg.guardians.id, { g: sg.guardians, child: r.first_name });
    }
  }
  const db = createAdminClient();
  const states = await parentLinkStates(db, user.schoolId, [...pairs.keys()]);
  const school = await schoolName(user.schoolId);
  let sent = 0, failed = 0, skipped = 0;
  for (const { g, child } of pairs.values()) {
    const st = states.get(g.id)?.state;
    if (st === "active" || st === "invited") { skipped++; continue; }
    const d = await deliverParentInvite(db, { guardianId: g.id, parentName: g.name, childFirst: child, schoolId: user.schoolId, school, phone: g.phone, actorId: user.id });
    if (d.status === "sent") sent++; else failed++;
  }
  revalidatePath("/students");
  if (!pairs.size) return { errors: { _form: "No parents on file for this class yet." } };
  const parts = [`${sent} sent`, skipped ? `${skipped} already signed in or waiting` : "", failed ? `${failed} could not be sent` : ""].filter(Boolean);
  return failed && !sent ? { errors: { _form: `Nothing was sent (${parts.join(", ")}). Check the WhatsApp settings.` } } : { ok: `Parent links: ${parts.join(", ")}.` };
}
