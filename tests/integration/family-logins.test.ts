/**
 * Student logins and parents' links against the real database (migration 20270115000001): a student signs in with their
 * own login, sees only themselves through student_me(), and reads nothing directly; two schools stay apart; links can
 * belong to a parent or a student; a laptop does one job. Runs on two throwaway schools and deletes them. Sends nothing.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/family-logins.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { ensureStudentLogin, setStudentPassword, studentEmail } from "@/lib/family-invites";
import { studentByAdmission, studentByCard } from "@/lib/student-signin";
import { inviteHash } from "@/lib/invites";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `family-test-${Date.now()}`;
const pw = `kid-${randomUUID().slice(0, 8)}`;
let db: SupabaseClient;
const schools: string[] = [], students: string[] = [], logins: string[] = [];
const uid = () => `04${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
const cardA = uid();

async function signIn(email: string, password: string) {
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message);
  return c;
}

describe.skipIf(!enabled)("student logins and parents' links", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { error: ready } = await db.from("students").select("login_id").limit(1);
    if (ready) throw new Error("Run the database update (20270115000001_parent_student_logins) first.");
    for (const n of ["A", "B"]) {
      const { data, error } = await db.from("schools").insert({ name: `${tag} ${n}`, plan: "premium" }).select("id").single();
      if (error) throw new Error(error.message);
      schools.push(data.id);
      const { data: c } = await db.from("classes").insert({ school_id: data.id, name: "Primary 1", card_sign_in: n === "A" }).select("id").single();
      const { data: s, error: se } = await db.from("students").insert({ school_id: data.id, admission_no: "P1/001", first_name: `Kid${n}`, last_name: "Test", class_id: c!.id }).select("id").single();
      if (se) throw new Error(se.message);
      students.push(s!.id);
      await db.from("attendance").insert({ school_id: data.id, holder_type: "student", holder_id: s!.id, date: new Date().toISOString().slice(0, 10), sign_in_at: new Date().toISOString() });
    }
    await db.from("cards").insert({ school_id: schools[0], uid: cardA, holder_type: "student", holder_id: students[0], status: "active" });
    for (const s of students) {
      const id = await ensureStudentLogin(db, { id: s, login_id: null });
      if (!id) throw new Error("no student login");
      logins.push(id);
      expect(await setStudentPassword(db, id, pw)).toBe(true);
    }
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const s of schools) await db.from("schools").delete().eq("id", s);
    for (const l of logins) {
      if ((await db.auth.admin.deleteUser(l)).error) {
        const again = await db.auth.admin.deleteUser(l);
        if (again.error) console.error("test login left behind", l, again.error.message);
      }
    }
  });

  it("makes one login per student, and finds it again rather than making a second", async () => {
    expect(await ensureStudentLogin(db, { id: students[0]!, login_id: null })).toBe(logins[0]);
    const { data } = await db.from("students").select("login_id").eq("id", students[0]!).single();
    expect(data!.login_id).toBe(logins[0]);
  });

  it("finds the student by admission number at their own school only", async () => {
    expect(await studentByAdmission(db, schools[0]!, "p1/001")).toEqual({ studentId: students[0], email: studentEmail(students[0]!) });
    expect((await studentByAdmission(db, schools[1]!, "P1/001"))?.studentId).toBe(students[1]);
  });

  it("lets the student see only themselves, and nothing directly", async () => {
    const kid = await signIn(studentEmail(students[0]!), pw);
    const { data: me } = await kid.rpc("student_me", { p_days: 30 });
    expect(me).toMatchObject({ first_name: "KidA", admission_no: "P1/001", class_name: "Primary 1", school_id: schools[0] });
    expect((me as { days: unknown[] }).days).toHaveLength(1);
    for (const t of ["students", "attendance", "guardians", "classes", "users", "cards", "schools", "login_invites", "devices"]) {
      const { data } = await kid.from(t).select("*").limit(5);
      expect(data ?? [], t).toEqual([]);
    }
    const { data: parents } = await kid.rpc("parent_children");
    expect(parents ?? []).toEqual([]);
    const { error } = await kid.rpc("guardian_sign_ins", { p_school: schools[0] });
    expect(error).not.toBeNull();
  });

  it("stops showing anything once the student has left", async () => {
    await db.from("students").update({ status: "withdrawn" }).eq("id", students[1]!);
    const kid = await signIn(studentEmail(students[1]!), pw);
    expect((await kid.rpc("student_me")).data).toBeNull();
    await db.from("students").update({ status: "active" }).eq("id", students[1]!);
  });

  it("signs in by card only in a card sign-in class, at the card's own school", async () => {
    expect(await studentByCard(db, schools[0]!, cardA)).toEqual({ ok: true, studentId: students[0], loginId: logins[0] });
    expect(await studentByCard(db, schools[1]!, cardA)).toMatchObject({ ok: false, status: 404 });
    await db.from("classes").update({ card_sign_in: false }).eq("school_id", schools[0]!);
    expect(await studentByCard(db, schools[0]!, cardA)).toMatchObject({ ok: false, status: 403 });
  });

  it("keeps links for parents and students, one person each, and laptops to one job", async () => {
    const { data: g } = await db.from("guardians").insert({ school_id: schools[0], name: "Test Parent", phone: `+23481${String(Date.now()).slice(-8)}` }).select("id").single();
    const expires = new Date(Date.now() + 86_400_000).toISOString();
    const row = { school_id: schools[0], token_hash: inviteHash(randomUUID()), expires_at: expires };
    expect((await db.from("login_invites").insert({ ...row, guardian_id: g!.id })).error).toBeNull();
    expect((await db.from("login_invites").insert({ ...row, token_hash: inviteHash(randomUUID()), student_id: students[0] })).error).toBeNull();
    expect((await db.from("login_invites").insert({ ...row, token_hash: inviteHash(randomUUID()), guardian_id: g!.id, student_id: students[0] })).error).not.toBeNull();
    expect((await db.from("login_invites").insert({ ...row, token_hash: inviteHash(randomUUID()) })).error).not.toBeNull();
    const dev = { school_id: schools[0], name: "ICT laptop", token_hash: inviteHash(randomUUID()) };
    expect((await db.from("devices").insert({ ...dev, student_login: true })).error).toBeNull();
    expect((await db.from("devices").insert({ ...dev, token_hash: inviteHash(randomUUID()), student_login: true, shared_room: true })).error).not.toBeNull();
    const { data: auto } = await db.from("schools").select("parent_links_auto").eq("id", schools[0]!).single();
    expect(auto!.parent_links_auto).toBe(false);
  });
});
