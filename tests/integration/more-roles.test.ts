/**
 * The accountant, cashier and transport officer against the real database (migration 20270114000001): each reads only
 * its own pages' tables, only at its own school, and changes nothing directly. Job titles stay on the right roles.
 * Runs on two throwaway schools and deletes them. Sends nothing.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/more-roles.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `roles-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const ROLES = ["accountant", "cashier", "transport", "teacher"] as const;
let db: SupabaseClient;
const schools: string[] = [], logins: string[] = [];
const as: Record<string, SupabaseClient> = {};

async function person(role: string, school: string, name: string) {
  const email = `${tag}-${name}@example.com`;
  const { data: u, error } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  if (error) throw new Error(error.message);
  logins.push(u.user!.id);
  const { error: e } = await db.from("users").insert({ id: u.user!.id, email, name: `Test ${name}`, role, school_id: school });
  if (e) throw new Error(`${role}: ${e.message}`);
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error: s } = await c.auth.signInWithPassword({ email, password: pw });
  if (s) throw new Error(s.message);
  return { id: u.user!.id, c };
}
const read = async (c: SupabaseClient, table: string) => ((await c.from(table).select("school_id")).data ?? []).map((r) => r.school_id as string);

describe.skipIf(!enabled)("accountant, cashier and transport officer", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { error: ready } = await db.from("school_members").select("title").limit(1);
    if (ready) throw new Error("Run the database update (20270114000001_more_roles) first.");
    for (const n of ["A", "B"]) {
      const { data, error } = await db.from("schools").insert({ name: `${tag} ${n}`, plan: "premium" }).select("id").single();
      if (error) throw new Error(error.message);
      schools.push(data.id);
      await db.from("fee_terms").insert({ school_id: data.id, name: "Term 1", due_on: "2027-01-31" });
      await db.from("guardians").insert({ school_id: data.id, name: "Test Parent", phone: `+23480${String(Date.now()).slice(-8)}` });
      await db.from("pickup_people").insert({ school_id: data.id, name: "Test Driver" });
      await db.from("students").insert({ school_id: data.id, admission_no: "T1", first_name: "Test", last_name: "Child" });
    }
    for (const r of ROLES) as[r] = (await person(r, schools[0]!, r)).c;
    as.otherAccountant = (await person("accountant", schools[1]!, "other")).c;
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const s of schools) await db.from("schools").delete().eq("id", s);
    for (const l of logins) {
      // Try twice: a missed delete would leave a test login behind.
      if ((await db.auth.admin.deleteUser(l)).error) {
        const again = await db.auth.admin.deleteUser(l);
        if (again.error) console.error("test login left behind", l, again.error.message);
      }
    }
  });

  it("each reads only its own pages' tables, at its own school", async () => {
    const A = schools[0];
    expect(await read(as.accountant!, "fee_terms")).toEqual([A]);
    expect(await read(as.accountant!, "students")).toEqual([A]);
    expect(await read(as.accountant!, "guardians")).toEqual([]);
    expect(await read(as.accountant!, "pickup_people")).toEqual([]);
    expect(await read(as.accountant!, "bank_accounts")).toEqual([]);
    expect(await read(as.cashier!, "fee_terms")).toEqual([]);
    expect(await read(as.cashier!, "students")).toEqual([A]);
    expect(await read(as.transport!, "pickup_people")).toEqual([A]);
    expect(await read(as.transport!, "guardians")).toEqual([A]);
    expect(await read(as.transport!, "fee_terms")).toEqual([]);
    expect(await read(as.otherAccountant!, "fee_terms")).toEqual([schools[1]]);
  });

  it("a teacher sees no more than before", async () => {
    expect(await read(as.teacher!, "fee_terms")).toEqual([]);
    expect(await read(as.teacher!, "pickup_people")).toEqual([]);
  });

  it("none of them can change anything directly", async () => {
    const A = schools[0];
    await as.accountant!.from("fee_terms").insert({ school_id: A, name: "Sneaky", due_on: "2027-02-01" });
    await as.transport!.from("pickup_people").insert({ school_id: A, name: "Sneaky" });
    await as.cashier!.from("students").update({ first_name: "Sneaky" }).eq("school_id", A);
    expect((await db.from("fee_terms").select("id").eq("name", "Sneaky")).data).toEqual([]);
    expect((await db.from("pickup_people").select("id").eq("name", "Sneaky")).data).toEqual([]);
    expect((await db.from("students").select("first_name").eq("school_id", A).single()).data?.first_name).toBe("Test");
  });

  it("keeps titles on the right roles", async () => {
    const A = schools[0]!;
    const t = logins[3]!; // the teacher
    expect((await db.from("school_members").update({ title: "head_of_department" }).eq("user_id", t).eq("school_id", A)).error).toBeNull();
    expect((await db.from("school_members").update({ title: "principal" }).eq("user_id", t).eq("school_id", A)).error?.message).toMatch(/school_members_title_ok/);
    await as.teacher!.from("school_members").update({ title: null }).eq("user_id", t); // nobody changes their own title
    expect((await db.from("school_members").select("title").eq("user_id", t).single()).data?.title).toBe("head_of_department");
  });
});
