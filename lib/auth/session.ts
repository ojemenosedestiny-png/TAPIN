import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { OPEN_WHEN_SUSPENDED, PROFILE_COLUMNS, canAccessAs, homePath, isAdminRole, isOrgKind, isRole, type Area, type OrgKind, type Role } from "./roles";

export type CurrentUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  schoolId: string | null;
  schoolName: string | null;
  /** "organisation" = staff only: pupil areas are hidden. "church" = church pages only. */
  schoolKind: OrgKind | null;
  /** TapIn has suspended the school: only the safety pages are open. */
  suspended: boolean;
  /** Has two-factor on but hasn't entered the code in this session yet. */
  needsMfa: boolean;
  /** Must turn two-factor on before using anything else (the super admin can see every school). */
  needsMfaSetup: boolean;
};

/**
 * The super admin must have two-factor on. TAPIN_ALLOW_SUPER_ADMIN_WITHOUT_2FA=1 exists only for the automated
 * browser tests (playwright.config.ts); never set it on the live site.
 */
export function mustSetUpMfa(role: Role, nextLevel: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  if (env.TAPIN_ALLOW_SUPER_ADMIN_WITHOUT_2FA === "1" && !env.VERCEL) return false; // ignored on Vercel, always
  return role === "super_admin" && nextLevel !== "aal2";
}

/** The logged-in staff member with their role, or null. Reads through RLS as that user. */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;

  const lookup = (columns: string) => supabase.from("users").select(columns).eq("id", auth.user.id)
    .maybeSingle<{ id: string; email: string; name: string; role: string; school_id: string | null; schools: unknown }>();
  let { data: profile, error } = await lookup(PROFILE_COLUMNS);
  // The new code is live a moment before the database update: nobody is suspended yet.
  if (error?.code === "42703") ({ data: profile, error } = await lookup(PROFILE_COLUMNS.replace(", status", "")));

  // A failed lookup is not "signed out": treating it so would bounce a signed-in person between pages for ever.
  if (error) throw new Error(`Could not load the signed-in user (${error.code})`);
  if (!profile || !isRole(profile.role)) return null;

  // Read from the session token: no network call.
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const needsMfa = aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2";
  const needsMfaSetup = mustSetUpMfa(profile.role, aal?.nextLevel);

  const school = profile.schools as unknown as { name: string; kind?: string; status?: string } | null;
  return {
    id: profile.id,
    email: profile.email,
    name: profile.name,
    role: profile.role,
    schoolId: profile.school_id,
    schoolName: school?.name ?? null,
    schoolKind: school ? (isOrgKind(school.kind) ? school.kind : "school") : null,
    suspended: school?.status === "suspended",
    needsMfa,
    needsMfaSetup,
  };
}

/** For pages and actions: returns the user or redirects to login / home. */
export async function requireArea(area: Area): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.needsMfa) redirect("/auth/mfa");
  if (user.needsMfaSetup && area !== "account") redirect("/account?setup=2fa");
  if (!canAccessAs(user.role, area, user.schoolKind)) redirect(homePath(user.role, user.schoolKind));
  if (user.suspended && !OPEN_WHEN_SUSPENDED.includes(area)) redirect("/suspended");
  return user;
}

export type SchoolUser = CurrentUser & { schoolId: string };

/** For school-scoped pages/actions: a school admin (or teacher, if allowed) with a school. */
export async function requireSchoolArea(area: Area): Promise<SchoolUser> {
  const user = await requireArea(area);
  if (!user.schoolId) redirect(homePath(user.role, user.schoolKind));
  return user as SchoolUser;
}

/** For actions shared by school and church pages (e.g. pickup cards): any one of these areas will do. */
export async function requireSchoolAreaAny(areas: readonly [Area, ...Area[]]): Promise<SchoolUser> {
  const user = await getCurrentUser();
  const may = (a: Area) => !!user && canAccessAs(user.role, a, user.schoolKind);
  // While suspended, the area that stays open (pickup, not families).
  const area = areas.find((a) => may(a) && (!user?.suspended || OPEN_WHEN_SUSPENDED.includes(a))) ?? areas.find(may) ?? areas[0];
  return requireSchoolArea(area);
}

/** For route handlers: returns the school admin or null (caller responds 401/403). */
export async function getSchoolAdmin(): Promise<SchoolUser | null> {
  const user = await getCurrentUser();
  if (!user || user.needsMfa || user.suspended || !isAdminRole(user.role) || !user.schoolId) return null;
  return user as SchoolUser;
}
