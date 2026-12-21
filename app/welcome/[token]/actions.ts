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
