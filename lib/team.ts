/**
 * Who works at a school (server only). A login can hold several roles, in one school or several: school_members
 * lists them, and users holds the one the person is working in now. Parents aren't here: they sign in by phone.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isOrgKind, isRole, isTitle, type OrgKind, type Role, type Title } from "@/lib/auth/roles";
import { groupOf, type SignInGroup } from "@/lib/auth/sign-in-pages";

type Db = SupabaseClient;
export type TeamMember = { id: string; name: string; email: string; role: Role; title: Title | null; staff_id: string | null };
export type Membership = { schoolId: string; schoolName: string; kind: OrgKind; role: Role; title: Title | null };

/** Job titles came with migration 20270114000001; until it runs, read without them (42703: no such column). */
async function withTitle<T>(run: (cols: string) => PromiseLike<{ data: T | null; error: { code?: string } | null }>, cols: string) {
  const first = await run(`${cols}, title`);
  return first.error?.code === "42703" ? run(cols) : first;
}
const titleOf = (m: unknown) => { const t = (m as { title?: unknown }).title; return isTitle(t) ? t : null; };

export const membershipKey = (schoolId: string | null, role: string) => `${schoolId ?? ""}:${role}`;

/** Everyone with a login at the school, once per role, including anyone working in another school just now. */
export async function schoolTeam(db: Db, schoolId: string, role?: Role): Promise<TeamMember[]> {
  const { data, error } = await withTitle((cols) => {
    const q = db.from("school_members").select(cols).eq("school_id", schoolId);
    return role ? q.eq("role", role) : q;
  }, "user_id, role, staff_id, users!inner(name, email)") as { data: Record<string, unknown>[] | null; error: { code?: string } | null };
  if (error) throw new Error(`Could not load the team (${error.code})`);
  return (data ?? []).flatMap((m) => {
    const u = m.users as unknown as { name: string; email: string };
    return isRole(m.role) ? [{ id: m.user_id as string, name: u.name, email: u.email, role: m.role, title: titleOf(m), staff_id: m.staff_id as string | null }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/** The signed-in person's own roles, for the switcher. */
export async function myMemberships(db: Db, userId: string): Promise<Membership[]> {
  const { data } = await withTitle((cols) => db.from("school_members").select(cols).eq("user_id", userId).order("created_at"), "school_id, role, schools(name, kind)") as { data: Record<string, unknown>[] | null };
  return (data ?? []).flatMap((m) => {
    const s = m.schools as unknown as { name: string; kind: string } | null;
    return s && isRole(m.role) ? [{ schoolId: m.school_id as string, schoolName: s.name, kind: isOrgKind(s.kind) ? s.kind : "school", role: m.role, title: titleOf(m) }] : [];
  });
}

/**
 * Is this member of staff also a parent at the same school (the phone on their staff record is a parent's there)?
 * Only decides whether to show "My children"; the parent portal still asks for the code sent to that phone.
 */
export async function isParentAtSchool(db: Db, userId: string, schoolId: string): Promise<boolean> {
  const { data: m } = await db.from("school_members").select("staff(phone)").eq("user_id", userId).eq("school_id", schoolId).not("staff_id", "is", null).limit(1).maybeSingle();
  const phone = (m?.staff as unknown as { phone: string | null } | null)?.phone;
  if (!phone) return false;
  const { data } = await db.from("guardians").select("id, student_guardians!inner(student_id)").eq("school_id", schoolId).eq("phone", phone).limit(1);
  return !!data?.length;
}

export type AddResult = { ok: true; existing: boolean; id: string } | { ok: false; field: "email" | "_form"; error: string };

/**
 * Gives someone a login at a school. A person who already has a TapIn login (at any school) keeps it, with their own
 * password, and gets this role as well; they carry on where they were until they switch.
 */
export async function addTeamMember(db: Db, o: { schoolId: string; name: string; email: string; password: string; role: Role; title?: Title | null }): Promise<AddResult> {
  const r = await addMember(db, o);
  if (r.ok && o.title && !(await setTitle(db, r.id, o.schoolId, o.role, o.title))) return { ok: false, field: "_form", error: "They were added, but their job title wasn't saved. Edit them to try again." };
  return r;
}

/** Sets (or clears) the job title on one of someone's roles at a school. */
export async function setTitle(db: Db, userId: string, schoolId: string, role: Role, title: Title | null): Promise<boolean> {
  const { error } = await db.from("school_members").update({ title }).eq("user_id", userId).eq("school_id", schoolId).eq("role", role);
  return !error;
}

async function addMember(db: Db, o: { schoolId: string; name: string; email: string; password: string; role: Role }): Promise<AddResult> {
  const { data: known } = await db.from("users").select("id, role").eq("email", o.email).maybeSingle();
  if (known) {
    if (known.role === "super_admin") return { ok: false, field: "email", error: "An account with this email already exists." };
    const { error } = await db.from("school_members").insert({ user_id: known.id, school_id: o.schoolId, role: o.role });
    if (error?.code === "23505") return { ok: false, field: "email", error: "This person already has that role here." };
    if (error) return { ok: false, field: "_form", error: "Could not add them. Please try again." };
    return { ok: true, existing: true, id: known.id as string };
  }
  const { data: created, error } = await db.auth.admin.createUser({ email: o.email, password: o.password, email_confirm: true });
  if (error || !created.user) {
    return error?.message.toLowerCase().includes("already")
      ? { ok: false, field: "email", error: "An account with this email already exists." }
      : { ok: false, field: "_form", error: "Could not create the login." };
  }
  const { error: pErr } = await db.from("users").insert({ id: created.user.id, school_id: o.schoolId, name: o.name, email: o.email, role: o.role });
  if (pErr) {
    await db.auth.admin.deleteUser(created.user.id); // don't leave a half-made login behind
    return { ok: false, field: "_form", error: "Could not save the login." };
  }
  return { ok: true, existing: false, id: created.user.id };
}

/**
 * Which sign-in pages a school uses: a group shows only when someone at the school belongs to it. Counts roles only,
 * so it never reveals who works there.
 */
export async function schoolSignInGroups(db: Db, schoolId: string): Promise<Set<SignInGroup>> {
  const { data } = await withTitle((cols) => db.from("school_members").select(cols).eq("school_id", schoolId), "role") as { data: Record<string, unknown>[] | null };
  const groups = new Set<SignInGroup>();
  for (const m of data ?? []) {
    const g = isRole(m.role) ? groupOf(m.role, titleOf(m)) : null;
    if (g) groups.add(g);
  }
  return groups;
}
