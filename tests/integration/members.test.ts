/**
 * Roles and memberships against the real database: Directors, one person with several roles, and staff who are
 * also parents. Runs on throwaway schools and logins and deletes them. Sends nothing.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/members.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { addTeamMember, isParentAtSchool, myMemberships, schoolTeam } from "@/lib/team";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `members-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const phone = `+234700007${Date.now().toString().slice(-4)}`;
const ids: Record<string, string> = {};
const logins = new Set<string>();
let db: SupabaseClient;

const ins = async (table: string, row: Record<string, unknown>) => {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
};
const add = async (who: string, schoolId: string, role: "director" | "school_admin" | "teacher" | "nurse") => {
  const r = await addTeamMember(db, { schoolId, name: who, email: `${tag}-${who}@example.com`, password: pw, role });
  if (!r.ok) throw new Error(r.error);
  logins.add(r.id);
  return r;
};
const signIn = async (email: string) => {
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  return c;
};
const students = async (c: SupabaseClient) => ((await c.from("students").select("id")).data ?? []).map((s) => s.id as string).sort();

describe.skipIf(!enabled)("roles and memberships", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    for (const s of ["a", "b"]) ids[s] = await ins("schools", { name: `${tag}-${s}` });
    ids.director = (await add("director", ids.a!, "director")).id;
    ids.tee = (await add("tee", ids.a!, "teacher")).id;
    ids.head = (await add("head", ids.b!, "school_admin")).id;
    ids.staff = await ins("staff", { school_id: ids.a, name: "Tee", phone });
    await db.rpc("member_update", { p_user: ids.tee, p_school: ids.a, p_role: "teacher", p_new_role: "teacher", p_staff: ids.staff });
    ids.class = await ins("classes", { school_id: ids.a, name: "JSS1", class_teacher_id: ids.tee });
    ids.pupil = await ins("students", { school_id: ids.a, class_id: ids.class, admission_no: "M-1", first_name: "Ada", last_name: "Obi" });
    ids.own = await ins("students", { school_id: ids.a, admission_no: "M-2", first_name: "Tobi", last_name: "Tee" });
    ids.atB = await ins("students", { school_id: ids.b, admission_no: "M-3", first_name: "Bayo", last_name: "Eze" });
    const guardian = await ins("guardians", { school_id: ids.a, name: "Tee", phone });
    await db.from("student_guardians").insert({ school_id: ids.a, student_id: ids.own, guardian_id: guardian });
  });

  afterAll(async () => {
    if (!db) return;
    for (const s of ["a", "b"]) if (ids[s]) await db.from("schools").delete().eq("id", ids[s]);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("a Director runs their own school and sees nothing of another", async () => {
    const c = await signIn(`${tag}-director@example.com`);
    expect(await students(c)).toEqual([ids.pupil, ids.own].sort());
    expect((await c.from("classes").insert({ school_id: ids.a, name: "JSS2" })).error).toBeNull();
    expect((await c.from("classes").insert({ school_id: ids.b, name: "JSS2" })).error).not.toBeNull();
  });

  it("the same person teaches here and is a parent here: work by email, children by phone", async () => {
    const work = await signIn(`${tag}-tee@example.com`);
    expect(await students(work)).toEqual([ids.pupil]);
    expect((await work.rpc("parent_children")).data).toEqual([]);
    expect(await isParentAtSchool(db, ids.tee!, ids.a!)).toBe(true);
    expect(await isParentAtSchool(db, ids.director!, ids.a!)).toBe(false);

    const email = `${tag}-phone@example.com`; // an email too, only so the test can sign in without a code
    const { data } = await db.auth.admin.createUser({ email, phone: phone.slice(1), password: pw, email_confirm: true, phone_confirm: true });
    logins.add(data.user!.id);
    const parent = await signIn(email);
    expect(((await parent.rpc("parent_children")).data as { student_id: string }[]).map((k) => k.student_id)).toEqual([ids.own]);
    expect(await students(parent)).toEqual([]);
  });

  it("one login, two schools: only the one they're working in, and never someone else's role", async () => {
    expect(await add("tee", ids.b!, "school_admin")).toMatchObject({ existing: true, id: ids.tee });
    expect((await myMemberships(db, ids.tee!)).map((m) => [m.schoolId, m.role])).toEqual([[ids.a, "teacher"], [ids.b, "school_admin"]]);
    const c = await signIn(`${tag}-tee@example.com`);
    expect(await students(c)).toEqual([ids.pupil]);
    expect((await db.rpc("member_switch", { p_user: ids.tee, p_school: ids.b, p_role: "school_admin" })).data).toBe(true);
    expect(await students(c)).toEqual([ids.atB]);
    expect((await schoolTeam(db, ids.a!, "teacher")).map((t) => t.id)).toEqual([ids.tee]); // still on A's team
    expect((await db.rpc("member_switch", { p_user: ids.tee, p_school: ids.a, p_role: "director" })).data).toBe(false);
    expect((await c.rpc("member_switch", { p_user: ids.tee, p_school: ids.a, p_role: "teacher" })).error).not.toBeNull();
    await db.rpc("member_switch", { p_user: ids.tee, p_school: ids.a, p_role: "teacher" });
    expect(await students(c)).toEqual([ids.pupil]);
  });

  it("a school keeps an admin, and nobody becomes a super admin", async () => {
    expect((await db.rpc("member_update", { p_user: ids.director, p_school: ids.a, p_role: "director", p_new_role: "teacher", p_staff: null })).error?.message).toContain("last_admin");
    expect((await db.rpc("member_remove", { p_user: ids.director, p_school: ids.a, p_role: "director" })).error?.message).toContain("last_admin");
    expect((await db.from("users").update({ role: "super_admin", school_id: null }).eq("id", ids.director!)).error?.message).toContain("super_admin_is_fixed");
    expect((await db.from("school_members").insert({ user_id: ids.head, school_id: ids.b, role: "cashier" })).error?.message).toContain("role_not_available");
  });
});
