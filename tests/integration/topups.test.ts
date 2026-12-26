/**
 * Wallet top-ups against a real Supabase project (throwaway school, cleaned up).
 * Flutterwave is faked (no money moves) and receipts are only queued, never sent.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/topups.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_FEE } from "@/lib/payment-fee";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { CheckoutConfig, CheckoutStatus } from "@/lib/flutterwave";
import type { TopupDeps } from "@/lib/topups-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const PHONE = `+234700009${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const ids: Record<string, string> = {};
let db: SupabaseClient;
let mod: typeof import("@/lib/topups-server");
let answer: typeof import("@/lib/whatsapp-assistant-server").answer;
let audit: typeof import("@/lib/wallet").audit;

// Fake Flutterwave: what it says about each reference.
const opay = new Map<string, CheckoutStatus>();
const cfg: CheckoutConfig = { key: "test" };
const deps: TopupDeps = {
  fee: NO_FEE, // these tests check the amounts without a payment fee; the fee has its own test
  config: () => cfg,
  create: async (_c, o) => ({ ok: true, url: `https://sandbox.invalid/pay/${o.reference}`, orderNo: `ORD-${o.reference.slice(-6)}` }),
  query: async (_c, reference) => opay.get(reference) ?? null,
  sendNow: false,
};
const paid = (reference: string, naira: number): NonNullable<CheckoutStatus> => ({ status: "SUCCESS", flutterwave: "successful", amountNaira: naira, currency: "NGN", reference, orderNo: "1001" });

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function balance(studentId: string) {
  const { data } = await db.from("wallets").select("balance_kobo").eq("kind", "student").eq("student_id", studentId).maybeSingle();
  return Number(data?.balance_kobo ?? 0);
}
async function topupFor(studentId: string, amountKobo: number) {
  const r = await mod.startTopup(db, { schoolId: ids.school, studentId, first: "Ada", guardianId: ids.guardian, payerName: "Ngozi Obi", phone: PHONE, amountKobo }, deps);
  if (!r.ok) throw new Error(r.error);
  return r.reference;
}

describe.skipIf(!enabled)("wallet top-ups", () => {
  beforeAll(async () => {
    mod = await import("@/lib/topups-server");
    ({ answer } = await import("@/lib/whatsapp-assistant-server"));
    ({ audit } = await import("@/lib/wallet"));
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `topup-test-${Date.now()}` });
    await db.from("school_features").insert({ school_id: ids.school, feature: "wallet", enabled: true });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "T-1", first_name: "Ada", last_name: "Obi" });
    ids.kola = await ins("students", { school_id: ids.school, admission_no: "T-2", first_name: "Kola", last_name: "Obi" });
    ids.guardian = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    for (const s of [ids.ada, ids.kola]) {
      const { error } = await db.from("student_guardians").insert({ school_id: ids.school, student_id: s, guardian_id: ids.guardian });
      if (error) throw new Error(error.message);
    }
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  });

  it("a parent tops up on WhatsApp: child, amount, payment link", async () => {
    expect((await answer(db, PHONE, "0", new Date(), deps)).reply).toContain("9 Top up wallet");
    expect((await answer(db, PHONE, "9", new Date(), deps)).reply).toBe("Which child is the top-up for? Reply with a number:\n1 Ada\n2 Kola");
    expect((await answer(db, PHONE, "1", new Date(), deps)).reply).toMatch(/^How much would you like to add to Ada's wallet\?/);
    expect((await answer(db, PHONE, "200", new Date(), deps)).reply).toMatch(/^The smallest top-up is ₦500\. How much/);
    const r = await answer(db, PHONE, "2,000", new Date(), deps);
    expect(r.reply).toContain("add ₦2,000 to Ada's wallet");
    expect(r.reply).toMatch(/https:\/\/sandbox\.invalid\/pay\/TAPIN-TOP-[0-9A-F]{12}/);
    const { data } = await db.from("topups").select("student_id, amount_kobo, status, guardian_id, provider_order").eq("school_id", ids.school);
    expect(data).toEqual([expect.objectContaining({ student_id: ids.ada, amount_kobo: 200_000, status: "pending", guardian_id: ids.guardian })]);
  });

  it("names the child and amount in one message", async () => {
    const r = await answer(db, PHONE, "top up Kola 1500", new Date(), deps);
    expect(r.reply).toContain("add ₦1,500 to Kola's wallet");
  });

  it("credits nothing until Flutterwave confirms the right amount", async () => {
    const ref = await topupFor(ids.ada, 300_000);
    opay.set(ref, { ...paid(ref, 3000), status: "PENDING" });
    expect((await mod.settleTopup(db, ref, deps)).status).toBe("pending");
    opay.set(ref, paid(ref, 30)); // "paid", but ₦30 instead of ₦3,000
    expect((await mod.settleTopup(db, ref, deps)).status).toBe("pending");
    expect(await balance(ids.ada)).toBe(0);
  });

  it("the same payment confirmed many times at once credits once, with one receipt", async () => {
    const ref = await topupFor(ids.ada, 500_000);
    opay.set(ref, paid(ref, 5000));
    const results = await Promise.all(Array.from({ length: 8 }, () => mod.settleTopup(db, ref, deps)));
    expect(results.every((r) => r.status === "paid")).toBe(true);
    expect(await balance(ids.ada)).toBe(500_000);
    const { data: tx } = await db.from("ledger_transactions").select("id").eq("reference", `topup:${ref}`);
    expect(tx).toHaveLength(1);
    const { data: receipts } = await db.from("sms_logs").select("type, phone, message, vars").eq("dedupe_key", `topup:${ref}`);
    expect(receipts).toHaveLength(1);
    expect(receipts![0]).toMatchObject({ type: "topup", phone: PHONE });
    expect(receipts![0]!.message).toMatch(/^₦5,000 has been added to Ada Obi's TapIn wallet at .+\. New balance: ₦5,000\.$/);
    expect(receipts![0]!.vars).toMatchObject({ "1": "Ada Obi", "2": "₦5,000", "3": "₦5,000" });
    // Asked again later: still paid, nothing new.
    expect((await mod.settleTopup(db, ref, deps)).status).toBe("paid");
    expect(await balance(ids.ada)).toBe(500_000);
  });

  it("shows the balance on WhatsApp", async () => {
    const r = await answer(db, PHONE, "10", new Date(), deps);
    expect(r.reply).toBe("Wallet balance:\nAda: ₦5,000\nKola: ₦0");
  });

  it("a failed card moves no money, and a retry on the same link still counts", async () => {
    const ref = await topupFor(ids.kola, 100_000);
    opay.set(ref, { ...paid(ref, 1000), status: "PENDING", flutterwave: "failed" });
    expect((await mod.settleTopup(db, ref, deps)).status).toBe("pending");
    expect(await balance(ids.kola)).toBe(0);
    opay.set(ref, paid(ref, 1000)); // the parent tried another card on the same checkout
    expect((await mod.settleTopup(db, ref, deps)).status).toBe("paid");
    expect(await balance(ids.kola)).toBe(100_000);
  });

  it("the sweep catches a lost webhook and expires abandoned links", async () => {
    const lost = await topupFor(ids.kola, 100_000);
    const abandoned = await topupFor(ids.kola, 100_000);
    await db.from("topups").update({ created_at: new Date(Date.now() - 5 * 60_000).toISOString() }).eq("reference", lost);
    await db.from("topups").update({ created_at: new Date(Date.now() - 7 * 3600_000).toISOString() }).eq("reference", abandoned);
    opay.set(lost, paid(lost, 1000));
    opay.set(abandoned, { ...paid(abandoned, 1000), status: "PENDING" });
    await mod.sweepTopups(db, deps);
    const { data } = await db.from("topups").select("reference, status").in("reference", [lost, abandoned]);
    expect(Object.fromEntries((data ?? []).map((t) => [t.reference, t.status]))).toEqual({ [lost]: "paid", [abandoned]: "expired" });
    expect(await balance(ids.kola)).toBe(200_000); // the retried top-up above, and the lost one
  });

  it("money for a closed wallet is flagged for a refund, not lost", async () => {
    // A child who has left: their empty wallet is closed, then a late payment arrives.
    const tolu = await ins("students", { school_id: ids.school, admission_no: "T-3", first_name: "Tolu", last_name: "Obi" });
    const ref = await topupFor(tolu, 100_000);
    const { ensureWallet } = await import("@/lib/wallet");
    const { data: closed } = await db.rpc("wallet_set_status", { p_wallet: await ensureWallet(ids.school, "student", { studentId: tolu }, db), p_status: "closed" });
    expect(closed).toMatchObject({ ok: true });
    opay.set(ref, paid(ref, 1000));
    expect((await mod.settleTopup(db, ref, deps)).status).toBe("unapplied");
    expect(await balance(tolu)).toBe(0);
    const { data: n } = await db.from("notifications").select("kind, message").eq("school_id", ids.school).eq("kind", "wallet");
    expect(n?.[0]?.message).toContain(ref);
  });

  it("the browser can't read or write top-ups without signing in", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { data } = await anon.from("topups").select("id").eq("school_id", ids.school);
    expect(data ?? []).toHaveLength(0);
    const { error } = await anon.from("topups").insert({ school_id: ids.school, student_id: ids.ada, reference: "TAPIN-TOP-000000000000", amount_kobo: 100 });
    expect(error).not.toBeNull();
  });

  it("with a payment fee: the parent is charged amount + fee, the child gets the amount", async () => {
    const { error: noCols } = await db.from("topups").select("fee_kobo").limit(1);
    if (noCols) return console.warn("payment fee: database update not run yet, skipped");
    const before = await balance(ids.ada);
    let charged = 0;
    const feeDeps: TopupDeps = { ...deps, fee: { bps: 150, capKobo: 200_000 }, create: async (c, o) => { charged = o.amountNaira; return deps.create!(c, o); } };
    const r = await mod.startTopup(db, { schoolId: ids.school, studentId: ids.ada, first: "Ada", guardianId: ids.guardian, payerName: "Ngozi Obi", phone: PHONE, amountKobo: 500_000 }, feeDeps);
    if (!r.ok) throw new Error(r.error);
    expect(r.feeKobo).toBe(7_615);
    expect(charged).toBe(5_076.15);
    opay.set(r.reference, paid(r.reference, 5_000)); // only the amount, without the fee: not paid in full
    expect((await mod.settleTopup(db, r.reference, feeDeps)).status).toBe("pending");
    opay.set(r.reference, paid(r.reference, 5_076.15));
    expect((await mod.settleTopup(db, r.reference, feeDeps)).status).toBe("paid");
    expect(await balance(ids.ada) - before).toBe(500_000);
  });

  it("the books still balance", async () => {
    expect(await audit(ids.school, db)).toMatchObject({ ledger_sum_kobo: 0, unbalanced: 0, wallet_mismatches: 0 });
  });
});
