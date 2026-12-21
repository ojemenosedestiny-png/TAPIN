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
import { membershipKey, myMemberships } from "@/lib/team";
import { LANDING_COOKIE, LANDING_OPTIONS } from "@/lib/auth/landing";
import { GROUP_TEXT, LAST_SIGN_IN_COOKIE, LAST_SIGN_IN_OPTIONS, PAGE_PATH, groupOf, isSignInGroup, pickRole, wrongPage } from "@/lib/auth/sign-in-pages";

/** `link`: where to go instead, when this was the wrong sign-in page for them. */
export type LoginState = { errors?: Record<string, string>; email?: string; link?: { href: string; label: string } };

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
  const group = formData.get("group");
  const onGroupPage = isSignInGroup(group);
  const site = profile.role === "super_admin" && !onGroupPage ? null : await siteSchool();
  const here = site ? (await myMemberships(createAdminClient(), profile.id)).filter((m) => m.schoolId === site.id) : [];
  if (site && !here.length) {
    await supabase.auth.signOut();
    return { errors: { _form: `This login isn't for ${site.name}. Sign in at ${new URL(SITE_URL).hostname} instead.` }, email: parsed.data.email };
  }
  // A role's own page (/director, /staff, /teacher) signs in only that group, and points anyone else to theirs.
  let landing: (typeof here)[number] | null = here[0] ?? null;
  if (site && onGroupPage) {
    const mine = here.filter((m) => groupOf(m.role, m.title) === group);
    if (!mine.length) {
      await supabase.auth.signOut();
      const theirs = here.map((m) => groupOf(m.role, m.title)).find(isSignInGroup);
      return theirs
        ? { errors: { _form: wrongPage(group, theirs) }, link: { href: PAGE_PATH[theirs], label: `Go to the ${GROUP_TEXT[theirs].name} sign-in` }, email: parsed.data.email }
        : { errors: { _form: `This sign-in is for ${GROUP_TEXT[group].who}.` }, email: parsed.data.email };
    }
    landing = pickRole(mine, profile.school_id === site.id ? profile.role : null);
    (await cookies()).set(LAST_SIGN_IN_COOKIE, group, LAST_SIGN_IN_OPTIONS);
  }

  // A fresh sign-in starts a fresh idle timer (a stale stamp from an old session would sign them straight out).
  (await cookies()).set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);
  // They work at several schools, or have several roles here: carry on in this school, in the role of the page they used.
  const move = site && landing && (profile.school_id !== site.id || (onGroupPage && profile.role !== landing.role)) ? landing : null;
  // Two-factor on: the password is only half of it, so nothing changes until the code is in (the role waits for it).
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
    if (move) (await cookies()).set(LANDING_COOKIE, membershipKey(move.schoolId, move.role), LANDING_OPTIONS);
    redirect("/auth/mfa");
  }
  if (move) {
    const { data: switched } = await createAdminClient().rpc("member_switch", { p_user: profile.id, p_school: move.schoolId, p_role: move.role });
    if (switched) redirect(homePath(move.role, move.kind));
  }
  redirect(homePath(profile.role));
}

export async function logout() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  (await cookies()).delete(LAST_ACTIVE_COOKIE);
  redirect("/login");
}
