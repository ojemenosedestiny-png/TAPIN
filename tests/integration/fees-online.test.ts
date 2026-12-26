/**
 * Fees online (9b) against a real Supabase project: a throwaway school, cleaned up afterwards.
 * Flutterwave is faked (no money moves) and WhatsApp messages are only queued, never sent.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/fees-online.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_FEE } from "@/lib/payment-fee";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { CheckoutConfig, CheckoutStatus } from "@/lib/flutterwave";
import type { FeeDeps } from "@/lib/fees-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const PHONE = `+234700008${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const ids: Record<string, string> = {};
let db: SupabaseClient;
let mod: typeof import("@/lib/fees-server");
let answer: typeof import("@/lib/whatsapp-assistant-server").answer;

const opay = new Map<string, CheckoutStatus>();
const cfg: CheckoutConfig = { key: "test" };
const deps: FeeDeps = {
  fee: NO_FEE, // these tests check the amounts without a payment fee; the fee has its own test
  config: () => cfg,
  create: async (_c, o) => ({ ok: true, url: `https://sandbox.invalid/pay/${o.reference}`, orderNo: null }),
  query: async (_c, reference) => opay.get(reference) ?? null,
  sendNow: false,
};
const paid = (reference: string, naira: number): NonNullable<CheckoutStatus> => ({ status: "SUCCESS", flutterwave: "successful", amountNaira: naira, currency: "NGN", reference, orderNo: "1001" });

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function bill(student: string) {
  const { data } = await db.from("fee_bills").select("id, code, total_kobo, paid_kobo, status, sent_at").eq("student_id", student).single();
  return data as { id: string; code: string; total_kobo: number; paid_kobo: number; status: string; sent_at: string | null };
}
async function feeWallet() {
  const { data } = await db.from("wallets").select("balance_kobo").eq("school_id", ids.school).eq("kind", "school_fees").maybeSingle();
  return Number(data?.balance_kobo ?? 0);
}
async function start(code: string, amountKobo: number) {
  const r = await mod.startFeePayment(db, { code, amountKobo }, deps);
  if (!r.ok) throw new Error(r.error);
  return r.reference;
}
const messages = async (type: string) => {
  const { data } = await db.from("sms_logs").select("phone, message, vars, dedupe_key").eq("school_id", ids.school).eq("type", type);
  return data ?? [];
};

describe.skipIf(!enabled)("fees: paying online", () => {
  beforeAll(async () => {
    mod = await import("@/lib/fees-server");
    ({ answer } = await import("@/lib/whatsapp-assistant-server"));
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `fees-online-test-${Date.now()}` });
    ids.nofees = await ins("schools", { name: `fees-online-off-${Date.now()}` });
    for (const feature of ["fees", "whatsapp_assistant"]) await db.from("school_features").insert({ school_id: ids.school, feature, enabled: true });
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "FO-1", first_name: "Ada", last_name: "Obi", class_id: ids.jss1 });
    ids.kola = await ins("students", { school_id: ids.school, admission_no: "FO-2", first_name: "Kola", last_name: "Obi", class_id: ids.jss1 });
    ids.guardian = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    for (const s of [ids.ada, ids.kola]) {
      const { error } = await db.from("student_guardians").insert({ school_id: ids.school, student_id: s, guardian_id: ids.guardian });
      if (error) throw new Error(error.message);
    }
    ids.term = await ins("fee_terms", { school_id: ids.school, name: "Second Term", due_on: "2027-01-15" });
    await ins("fee_items", { school_id: ids.school, term_id: ids.term, class_id: null, kind: "tuition", label: "Tuition", amount_kobo: 10_000_000 });
    const { error } = await db.rpc("fee_issue_bills", { p_term: ids.term, p_actor: null });
    if (error) throw new Error(error.message);
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().in("id", [ids.school, ids.nofees]);
  }, 90_000);

  it("sends each bill to the parents once, with the pay link", async () => {
    expect(await mod.sendBills(db, { schoolId: ids.school, termId: ids.term })).toEqual({ bills: 2, messages: 2 });
    const sent = await messages("fee_bill");
    const ada = await bill(ids.ada);
    expect(ada.sent_at).not.toBeNull();
    expect(sent.find((m) => (m.vars as Record<string, string>)["1"] === "Ada")?.vars).toEqual({
      1: "Ada", 2: "Second Term", 3: "₦100,000 by 15 January 2027", 4: `https://www.tapinsafe.app/pay/${ada.code}`,
    });
    expect(await mod.sendBills(db, { schoolId: ids.school, termId: ids.term })).toEqual({ bills: 0, messages: 0 });
  });

  it("refuses amounts over what's owed, under ₦1,000, or on unknown bills", async () => {
    const { code } = await bill(ids.ada);
    expect(await mod.startFeePayment(db, { code, amountKobo: 10_000_001 }, deps)).toEqual({ ok: false, error: expect.stringMatching(/most you can pay/) });
    expect(await mod.startFeePayment(db, { code, amountKobo: 50_000 }, deps)).toEqual({ ok: false, error: expect.stringMatching(/smallest/) });
    expect((await mod.startFeePayment(db, { code: "0000000000000000", amountKobo: 100_000 }, deps)).ok).toBe(false);
    expect((await mod.startFeePayment(db, { code, amountKobo: 100_000 }, { ...deps, config: () => null })).ok).toBe(false);
  });

  it("a part payment counts once, through the ledger, and the receipt is queued", async () => {
    const { code } = await bill(ids.ada);
    const ref = await start(code, 4_000_000);
    expect((await bill(ids.ada)).paid_kobo).toBe(0); // pending money doesn't count
    expect((await mod.settleFeePayment(db, ref, deps)).status).toBe("pending");
    opay.set(ref, paid(ref, 40_000));
    expect(await mod.settleFeePayment(db, ref, deps)).toEqual({ status: "paid", code });
    expect(await mod.settleFeePayment(db, ref, deps)).toEqual({ status: "paid", code }); // a second callback changes nothing
    const b = await bill(ids.ada);
    expect([b.paid_kobo, b.status]).toEqual([4_000_000, "open"]);
    expect(await feeWallet()).toBe(4_000_000);
    const { data: tx } = await db.from("ledger_transactions").select("kind, amount_kobo, status").eq("reference", `fee:${ref}`);
    expect(tx).toEqual([{ kind: "fee_payment", amount_kobo: 4_000_000, status: "completed" }]);
    const receipts = await messages("fee_receipt");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.vars).toEqual({ 1: "Ada", 2: "₦40,000", 3: "₦60,000", 4: expect.stringContaining("fees-online-test") });
  });

  it("the rest of the bill paid makes it paid; a wrong amount is never credited", async () => {
    const { code } = await bill(ids.ada);
    const short = await start(code, 6_000_000);
    opay.set(short, paid(short, 5_000)); // Flutterwave says less was paid than asked: not credited
    expect((await mod.settleFeePayment(db, short, deps)).status).toBe("pending");
    const ref = await start(code, 6_000_000);
    opay.set(ref, paid(ref, 60_000));
    expect((await mod.settleFeePayment(db, ref, deps)).status).toBe("paid");
    const b = await bill(ids.ada);
    expect([b.paid_kobo, b.status]).toEqual([10_000_000, "paid"]);
    expect(await feeWallet()).toBe(10_000_000);
    expect((await mod.startFeePayment(db, { code, amountKobo: 100_000 }, deps)).ok).toBe(false); // nothing left to pay
  });

  it("the sweep catches lost callbacks and expires old links", async () => {
    const { code } = await bill(ids.kola);
    const lost = await start(code, 1_000_000);
    const old = await start(code, 1_000_000);
    const past = new Date(Date.now() - 2 * 60_000).toISOString();
    await db.from("fee_payments").update({ created_at: past }).in("reference", [lost, old]);
    opay.set(lost, paid(lost, 10_000));
    const later = new Date(Date.now() + 7 * 60 * 60_000);
    const r = await mod.sweepFeePayments(db, deps, later);
    expect(r.paid).toBeGreaterThanOrEqual(1);
    const { data } = await db.from("fee_payments").select("reference, status").in("reference", [lost, old]);
    expect(Object.fromEntries((data ?? []).map((p) => [p.reference, p.status]))).toEqual({ [lost]: "paid", [old]: "expired" });
  });

  it("reminds parents 7 days before, on the day and weekly after, once a day, only for what's owed", async () => {
    const at = (d: string) => new Date(`${d}T07:30:00+01:00`);
    expect((await mod.sendFeeReminders(db, at("2027-01-09"))).messages).toBe(0); // 6 days before: nothing
    await mod.sendFeeReminders(db, at("2027-01-08"));
    await mod.sendFeeReminders(db, at("2027-01-08")); // the cron running twice sends once
    let mine = (await messages("fee_reminder")).filter((m) => m.dedupe_key.includes("2027-01-08"));
    expect(mine).toHaveLength(1); // Kola still owes; Ada has paid
    expect(mine[0]!.message).toContain("Kola's fees for Second Term are due on 15 January 2027. Still owing: ₦90,000");
    await mod.sendFeeReminders(db, at("2027-01-22"));
    mine = (await messages("fee_reminder")).filter((m) => m.dedupe_key.includes("2027-01-22"));
    expect(mine[0]!.message).toContain("were due on 15 January 2027");
    await db.from("fee_terms").update({ reminders: false }).eq("id", ids.term);
    expect((await mod.sendFeeReminders(db, at("2027-01-29"))).messages).toBe(0);
  });

  it("answers the parent's fees question on WhatsApp with each balance and link", async () => {
    const reply = (await answer(db, PHONE, "4", new Date(), {})).reply;
    expect(reply).toContain("Ada (Second Term): fully paid, ₦100,000");
    const kola = await bill(ids.kola);
    expect(reply).toContain(`Kola (Second Term): ₦90,000 owing (₦10,000 paid), due 15 January 2027. Pay any amount here: https://www.tapinsafe.app/pay/${kola.code}`);
  });

  it("keeps the books balanced, and a school without the fees feature has no pay link", async () => {
    const { data: auditRow, error } = await db.rpc("ledger_audit", { p_school: ids.school });
    if (error) throw new Error(error.message);
    expect(auditRow).toMatchObject({ ledger_sum_kobo: 0, unbalanced: 0, wallet_mismatches: 0 });
    const { code } = await bill(ids.kola);
    await db.from("school_features").update({ enabled: false }).eq("school_id", ids.school).eq("feature", "fees");
    expect(await mod.billByCode(db, code)).toBeNull();
    await db.from("school_features").update({ enabled: true }).eq("school_id", ids.school).eq("feature", "fees");
  });

  it("the fee wallet can never go below zero", async () => {
    const { data } = await db.from("wallets").select("id").eq("school_id", ids.school).eq("kind", "school_fees").single();
    const { error } = await db.from("wallets").update({ balance_kobo: -1 }).eq("id", data!.id);
    expect(error).not.toBeNull();
  });
});
