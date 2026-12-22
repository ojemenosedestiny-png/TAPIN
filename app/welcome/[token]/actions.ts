"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { LAST_ACTIVE_COOKIE, LAST_ACTIVE_OPTIONS } from "@/lib/auth/idle";
import { writeAudit } from "@/lib/audit";
import { acceptInvite } from "@/lib/invites";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { fieldErrors, passwordSchema } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";
import { homePath } from "@/lib/auth/roles";
import { LAST_SIGN_IN_COOKIE, LAST_SIGN_IN_OPTIONS, groupOf, pickRole } from "@/lib/auth/sign-in-pages";
import { myMemberships } from "@/lib/team";
import { ensureStudentLogin, giveBackInvite, openFamilyInvite, setStudentPassword, studentPasswordProblem, spendInvite } from "@/lib/family-invites";

const schema = z.object({ token: z.string(), password: passwordSchema, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The two passwords don't match.", path: ["confirm"] });

/** The person TapIn added chooses their password and is signed in. */
export async function choosePassword(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = schema.safeParse({ token: fd.get("token"), password: fd.get("password"), confirm: fd.get("confirm") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!(await checkRateLimitShared(`invite:${ip}`, { max: 20, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many attempts. Try again in an hour." } };

  const done = await acceptInvite(createAdminClient(), parsed.data.token, parsed.data.password);
  if (!done.ok) return { errors: { _form: done.error } };
  const { invite } = done;
  await writeAudit({ schoolId: invite.schoolId, actorId: invite.userId, action: "user.invite_used", entity: "users", entityId: invite.userId });

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email: invite.email, password: parsed.data.password });
  if (error) redirect("/login"); // the password is saved; they can type it
  const jar = await cookies();
  jar.set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);
  // Straight to their own page, at the school that invited them, in the role they were added for.
  const db = createAdminClient();
  const role = pickRole((await myMemberships(db, invite.userId)).filter((m) => m.schoolId === invite.schoolId));
  if (!role) redirect("/today");
  const group = groupOf(role.role, role.title);
  if (group) jar.set(LAST_SIGN_IN_COOKIE, group, LAST_SIGN_IN_OPTIONS);
  await db.rpc("member_switch", { p_user: invite.userId, p_school: invite.schoolId, p_role: role.role });
  redirect(homePath(role.role, role.kind));
}

// ---------------------------------------------------------------------------------------------------------------
// Parents' and students' links (lib/family-invites.ts)
// ---------------------------------------------------------------------------------------------------------------

export type FamilyState = ActionState & { step?: "code" | "done" };
const GONE = "This link has been used or is too old. Ask the school for a new one.";
const ipOf = async () => (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

/** A parent's link: send the WhatsApp code to the number the school has for them (the code proves it's theirs). */
export async function sendInviteCode(_prev: FamilyState, fd: FormData): Promise<FamilyState> {
  const db = createAdminClient();
  const invite = await openFamilyInvite(db, String(fd.get("token") ?? ""));
  if (!invite || invite.kind !== "parent") return { errors: { _form: GONE } };
  const ip = await ipOf();
  if (!(await checkRateLimitShared(`parent-otp-ip:${ip}`, { max: 10, windowMs: 60 * 60_000 })).ok || !(await checkRateLimitShared(`parent-otp:${invite.phone}`, { max: 3, windowMs: 15 * 60_000 })).ok) {
    return { errors: { _form: "Too many codes requested. Wait 15 minutes and try again." } };
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({ phone: invite.phone, options: { shouldCreateUser: true, channel: "sms" } });
  if (error) {
    console.error("parent invite otp", error.message);
    return { errors: { _form: "We couldn't send a code right now. Please try again in a few minutes." } };
  }
  return { step: "code", ok: "Code sent by WhatsApp." };
}

/** The code is right: the link is used up and the parent is signed in. They can choose a password on their page. */
export async function verifyInviteCode(_prev: FamilyState, fd: FormData): Promise<FamilyState> {
  const code = String(fd.get("code") ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return { step: "code", errors: { code: "Enter the 6-digit code we sent you on WhatsApp." } };
  const db = createAdminClient();
  const invite = await openFamilyInvite(db, String(fd.get("token") ?? ""));
  if (!invite || invite.kind !== "parent") return { errors: { _form: GONE } };
  if (!(await checkRateLimitShared(`parent-verify:${invite.phone}`, { max: 6, windowMs: 15 * 60_000 })).ok) {
    return { step: "code", errors: { code: "Too many wrong codes. Ask for a new code in 15 minutes." } };
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ phone: invite.phone, token: code, type: "sms" });
  if (error) return { step: "code", errors: { code: "That code didn't work or has expired. Check it, or ask for a new one." } };
  await spendInvite(db, invite.id);
  await writeAudit({ schoolId: invite.schoolId, actorId: null, action: "guardian.invite_used", entity: "guardians", entityId: invite.guardianId, details: { by: "link and WhatsApp code" } });
  const jar = await cookies();
  jar.set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);
  jar.set(LAST_SIGN_IN_COOKIE, "parent", LAST_SIGN_IN_OPTIONS);
  redirect("/parent?welcome=1");
}

const childSchema = z.object({ token: z.string(), password: z.string(), confirm: z.string() });

/** A student's link, opened by a parent: they choose the child's password together. Nobody is signed in. */
export async function setChildPassword(_prev: FamilyState, fd: FormData): Promise<FamilyState> {
  const parsed = childSchema.safeParse({ token: fd.get("token"), password: fd.get("password"), confirm: fd.get("confirm") });
  if (!parsed.success) return { errors: { _form: "Please fill in both boxes." } };
  const problem = studentPasswordProblem(parsed.data.password);
  if (problem) return { errors: { password: problem } };
  if (parsed.data.password !== parsed.data.confirm) return { errors: { confirm: "The two passwords don't match." } };
  if (!(await checkRateLimitShared(`invite:${await ipOf()}`, { max: 20, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many attempts. Try again in an hour." } };
  const db = createAdminClient();
  const invite = await openFamilyInvite(db, parsed.data.token);
  if (!invite || invite.kind !== "student" || !(await spendInvite(db, invite.id))) return { errors: { _form: GONE } };
  const loginId = await ensureStudentLogin(db, { id: invite.studentId, login_id: invite.loginId });
  if (!loginId || !(await setStudentPassword(db, loginId, parsed.data.password))) {
    await giveBackInvite(db, invite.id); // let them try again
    return { errors: { _form: "Could not save that password. Try a different one." } };
  }
  await writeAudit({ schoolId: invite.schoolId, actorId: null, action: "student.invite_used", entity: "students", entityId: invite.studentId });
  return { step: "done", ok: "Saved." };
}
