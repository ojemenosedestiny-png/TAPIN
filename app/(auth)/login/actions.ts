"use server";

import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { LAST_ACTIVE_COOKIE, LAST_ACTIVE_OPTIONS } from "@/lib/auth/idle";
import { createClient } from "@/lib/supabase/server";
import { fieldErrors, loginSchema } from "@/lib/validation";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { homePath, isRole } from "@/lib/auth/roles";
import { siteSchool } from "@/lib/brand-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { SITE_URL } from "@/lib/site";
import { myMemberships } from "@/lib/team";

export type LoginState = { errors?: Record<string, string>; email?: string };

export async function login(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const raw = { email: formData.get("email"), password: formData.get("password") };
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) return { errors: fieldErrors(parsed.error), email: String(raw.email ?? "") };

  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  // Per address + account, and per account from anywhere (guessing spread over many addresses).
  const perIp = await checkRateLimitShared(`login:${ip}:${parsed.data.email}`, { max: 5, windowMs: 15 * 60 * 1000 });
  const perAccount = perIp.ok ? await checkRateLimitShared(`login-account:${parsed.data.email}`, { max: 15, windowMs: 60 * 60 * 1000 }) : perIp;
  const limit = perIp.ok ? perAccount : perIp;
  if (!limit.ok) {
    return {
      errors: { _form: `Too many attempts. Try again in ${Math.ceil(limit.retryAfterMs / 60000)} minutes.` },
      email: parsed.data.email,
    };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    // Same message for wrong email or password: don't reveal which accounts exist.
    return { errors: { _form: "Email or password is incorrect." }, email: parsed.data.email };
  }

  // Must have a staff profile, otherwise the account is not usable.
  const { data: userData } = await supabase.auth.getUser();
  const { data: profile } = await supabase.from("users").select("id, role, school_id").eq("id", userData.user?.id ?? "").maybeSingle();
  if (!profile || !isRole(profile.role)) {
    await supabase.auth.signOut();
    return { errors: { _form: "This account has not been set up for TapIn. Contact your school admin." } };
  }

  // On a school's own address: only people who work there (and TapIn).
  const site = profile.role === "super_admin" ? null : await siteSchool();
  const here = site ? (await myMemberships(createAdminClient(), profile.id)).filter((m) => m.schoolId === site.id) : [];
  if (site && !here.length) {
    await supabase.auth.signOut();
    return { errors: { _form: `This login isn't for ${site.name}. Sign in at ${new URL(SITE_URL).hostname} instead.` }, email: parsed.data.email };
  }

  // A fresh sign-in starts a fresh idle timer (a stale stamp from an old session would sign them straight out).
  (await cookies()).set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);
  // Two-factor on: the password is only half of it.
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") redirect("/auth/mfa");
  // They work at several schools and were last in another one: carry on in this one.
  if (site && profile.school_id !== site.id) {
    const { data: switched } = await createAdminClient().rpc("member_switch", { p_user: profile.id, p_school: site.id, p_role: here[0]!.role });
    if (switched) redirect(homePath(here[0]!.role, here[0]!.kind));
  }
  redirect(homePath(profile.role));
}

export async function logout() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  (await cookies()).delete(LAST_ACTIVE_COOKIE);
  redirect("/login");
}
