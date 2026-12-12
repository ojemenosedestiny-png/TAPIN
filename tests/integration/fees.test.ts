/**
 * Fees (9a) against a real Supabase project: a throwaway school, cleaned up afterwards.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/fees.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const ids: Record<string, string> = {};
let db: SupabaseClient;
let ref = 0;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const bill = async (student: string) => {
  const { data, error } = await db.from("fee_bills").select("id, total_kobo, paid_kobo, status, code").eq("term_id", ids.term).eq("student_id", student).maybeSingle();
  if (error) throw new Error(error.message);
  return data as { id: string; total_kobo: number; paid_kobo: number; status: string; code: string } | null;
};
const pay = (billId: string, student: string, kobo: number, school = ids.school) =>
  db.from("fee_payments").insert({ school_id: school, bill_id: billId, student_id: student, method: "cash", reference: `cash-test-${Date.now()}-${ref++}`, amount_kobo: kobo, status: "paid", paid_at: new Date().toISOString() }).select("id").single();
const issue = async () => {
  const { data, error } = await db.rpc("fee_issue_bills", { p_term: ids.term, p_actor: null });
  if (error) throw new Error(error.message);
  return data as number;
};

describe.skipIf(!enabled)("fees: bills and office payments", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `fees-test-${Date.now()}` });
    ids.other = await ins("schools", { name: `fees-test-other-${Date.now()}` });
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    ids.jss2 = await ins("classes", { school_id: ids.school, name: "JSS2" });
    ids.ss1 = await ins("classes", { school_id: ids.school, name: "SS1" });
    const kid = (k: string, cls: string) => ins("students", { school_id: ids.school, admission_no: `F-${k}`, first_name: k, last_name: "Obi", class_id: cls });
    ids.ada = await kid("Ada", ids.jss1);
    ids.bayo = await kid("Bayo", ids.jss1);
    ids.chi = await kid("Chi", ids.jss2);
    ids.dami = await kid("Dami", ids.ss1);   // SS1 has no tuition set, but the every-class extra applies
    ids.left = await kid("Efe", ids.jss1);
    await db.from("students").update({ status: "withdrawn" }).eq("id", ids.left);
    ids.outsider = await ins("students", { school_id: ids.other, admission_no: "F-out", first_name: "Out", last_name: "Sider" });

    ids.term = await ins("fee_terms", { school_id: ids.school, name: "First term", due_on: "2027-01-20" });
    await ins("fee_items", { school_id: ids.school, term_id: ids.term, class_id: ids.jss1, kind: "tuition", label: "Tuition", amount_kobo: 15_000_000 });
    await ins("fee_items", { school_id: ids.school, term_id: ids.term, class_id: ids.jss2, kind: "tuition", label: "Tuition", amount_kobo: 10_000_000 });
    await ins("fee_items", { school_id: ids.school, term_id: ids.term, class_id: null, kind: "extra", label: "PTA levy", amount_kobo: 500_000 });
    await ins("fee_discounts", { school_id: ids.school, student_id: ids.bayo, percent: 10, reason: "Sibling" });
    await ins("fee_discounts", { school_id: ids.school, student_id: ids.chi, amount_kobo: 50_000_000, reason: "Scholarship" });
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().in("id", [ids.school, ids.other]);
  }, 90_000);

  it("creates one bill per active child, with class fees, extras and discounts off tuition", async () => {
    expect(await issue()).toBe(4);
    expect((await bill(ids.ada))?.total_kobo).toBe(15_500_000);
    expect((await bill(ids.bayo))?.total_kobo).toBe(15_500_000 - 1_500_000);
    expect((await bill(ids.chi))?.total_kobo).toBe(500_000);   // the scholarship is capped at the tuition
    expect((await bill(ids.dami))?.total_kobo).toBe(500_000);
    expect(await bill(ids.left)).toBeNull();
    expect((await bill(ids.ada))?.code).toMatch(/^[0-9a-f]{16}$/);
    const { data: lines } = await db.from("fee_bill_lines").select("kind, label, amount_kobo").eq("bill_id", (await bill(ids.bayo))!.id).order("id");
    expect(lines).toEqual([
      { kind: "tuition", label: "Tuition", amount_kobo: 15_000_000 },
      { kind: "extra", label: "PTA levy", amount_kobo: 500_000 },
      { kind: "discount", label: "Discount: Sibling", amount_kobo: -1_500_000 },
    ]);
    const { data: term } = await db.from("fee_terms").select("issued_at").eq("id", ids.term).single();
    expect(term?.issued_at).not.toBeNull();
  });

  it("running it again only bills children who joined since", async () => {
    expect(await issue()).toBe(0);
    ids.new = await ins("students", { school_id: ids.school, admission_no: "F-new", first_name: "Femi", last_name: "Obi", class_id: ids.jss2 });
    expect(await issue()).toBe(1);
    expect((await bill(ids.new))?.total_kobo).toBe(10_500_000);
  });

  it("part payments add up; the bill is paid when nothing is outstanding; an undone payment owes again", async () => {
    const b = (await bill(ids.ada))!;
    await pay(b.id, ids.ada, 5_000_000);
    expect(await bill(ids.ada)).toMatchObject({ paid_kobo: 5_000_000, status: "open" });
    const { data: second } = await pay(b.id, ids.ada, 10_500_000);
    expect(await bill(ids.ada)).toMatchObject({ paid_kobo: 15_500_000, status: "paid" });
    await db.from("fee_payments").update({ status: "void", voided_at: new Date().toISOString() }).eq("id", second!.id);
    expect(await bill(ids.ada)).toMatchObject({ paid_kobo: 5_000_000, status: "open" });
  });

  it("an adjustment changes the total; a cancelled bill stays cancelled", async () => {
    const b = (await bill(ids.dami))!;
    await db.from("fee_bill_lines").insert({ bill_id: b.id, school_id: ids.school, kind: "adjustment", label: "Lost book", amount_kobo: 300_000 });
    expect((await bill(ids.dami))?.total_kobo).toBe(800_000);
    await db.from("fee_bills").update({ status: "cancelled" }).eq("id", b.id);
    await db.from("fee_bill_lines").insert({ bill_id: b.id, school_id: ids.school, kind: "adjustment", label: "Correction", amount_kobo: -300_000 });
    expect(await bill(ids.dami)).toMatchObject({ total_kobo: 500_000, status: "cancelled" });
  });

  it("refuses rows that point at another school", async () => {
    const b = (await bill(ids.chi))!;
    expect((await pay(b.id, ids.chi, 1000, ids.other)).error).not.toBeNull();
    expect((await pay(b.id, ids.outsider, 1000)).error).not.toBeNull();
    const { error } = await db.from("fee_discounts").insert({ school_id: ids.school, student_id: ids.outsider, percent: 5, reason: "Sibling" });
    expect(error).not.toBeNull();
    const { error: lineErr } = await db.from("fee_bill_lines").insert({ bill_id: b.id, school_id: ids.other, kind: "adjustment", label: "Wrong school", amount_kobo: 100 });
    expect(lineErr).not.toBeNull();
  });

  it("signed-out visitors see nothing and cannot write or create bills", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    for (const t of ["fee_terms", "fee_items", "fee_discounts", "fee_bills", "fee_bill_lines", "fee_payments"]) {
      const { data } = await anon.from(t).select("*").limit(5);
      expect(data ?? []).toEqual([]);
    }
    const { error } = await anon.from("fee_terms").insert({ school_id: ids.school, name: "Hack", due_on: "2027-01-01" });
    expect(error).not.toBeNull();
    expect((await anon.rpc("fee_issue_bills", { p_term: ids.term, p_actor: null })).error).not.toBeNull();
  });
});
