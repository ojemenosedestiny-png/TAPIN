/**
 * Payouts, withdrawals, refunds and the books check, against a real Supabase project (throwaway school,
 * cleaned up). No money moves anywhere: payouts are marked paid by hand, messages are only queued.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/payouts.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const PHONE = `+234700007${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const VENDOR_PHONE = `+234700006${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const ADA_UID = `04${Math.random().toString(16).slice(2, 14).toUpperCase().padEnd(12, "0")}`;
const ids: Record<string, string> = {};
let db: SupabaseClient;
let pos: typeof import("@/lib/pos-server");
let payouts: typeof import("@/lib/payouts-server");
let wallet: typeof import("@/lib/wallet");
let answer: typeof import("@/lib/whatsapp-assistant-server").answer;
let n = 0;
const clientId = () => `pay-${Date.now()}-${++n}`;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const sale = () => pos.sell(db, ids.till!, { uid: ADA_UID, items: [{ product_id: ids.pie!, qty: 1 }], clientId: clientId(), soldAt: new Date().toISOString(), offline: false }, ids.school);
const wal = async (kind: string, col: string, id: string) => {
  const { data } = await db.from("wallets").select("balance_kobo, held_kobo").eq("kind", kind).eq(col, id).single();
  return { balance: Number(data?.balance_kobo), held: Number(data?.held_kobo) };
};

describe.skipIf(!enabled)("payouts, withdrawals, refunds", () => {
  beforeAll(async () => {
    process.env.BANK_DATA_KEY ||= randomBytes(32).toString("base64");
    pos = await import("@/lib/pos-server");
    payouts = await import("@/lib/payouts-server");
    wallet = await import("@/lib/wallet");
    ({ answer } = await import("@/lib/whatsapp-assistant-server"));
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `payout-test-${Date.now()}` });
    await db.from("school_features").insert([
      { school_id: ids.school, feature: "wallet", enabled: true },
      { school_id: ids.school, feature: "whatsapp_assistant", enabled: true },
    ]);
    await db.from("wallet_settings").insert({ school_id: ids.school, default_daily_limit_kobo: 5_000_000, tapin_fee_bps: 250, withdrawal_fee_kobo: 0, refund_window_minutes: 30 });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "W-1", first_name: "Ada", last_name: "Obi" });
    ids.guardian = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids.ada, guardian_id: ids.guardian });
    await ins("cards", { school_id: ids.school, uid: ADA_UID, holder_type: "student", holder_id: ids.ada });
    ids.vendor = await ins("vendors", { school_id: ids.school, name: "Tuck shop", contact_phone: VENDOR_PHONE, commission_percent: 5 });
    ids.till = await ins("devices", { school_id: ids.school, name: "Till", token_hash: hashDeviceToken(generateDeviceToken()), vendor_id: ids.vendor });
    ids.otherVendor = await ins("vendors", { school_id: ids.school, name: "Bookshop", kind: "bookshop" });
    ids.otherTill = await ins("devices", { school_id: ids.school, name: "Book till", token_hash: hashDeviceToken(generateDeviceToken()), vendor_id: ids.otherVendor });
    ids.pie = await ins("products", { school_id: ids.school, vendor_id: ids.vendor, name: "Meat pie", price_kobo: 100_000, category: "snacks" });
    const clearing = await wallet.ensureWallet(ids.school, "clearing", {}, db);
    const ada = await wallet.ensureWallet(ids.school, "student", { studentId: ids.ada }, db);
    await wallet.post({ school: ids.school, reference: `payout-test-topup-${ids.school}`, kind: "topup", lines: wallet.transfer(clearing, ada, 1_000_000) }, db);
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  });

  it("a till refunds its own sale once, within the window; the parent is told", async () => {
    const s = await sale();
    expect(s.ok).toBe(true);
    expect((await payouts.refundSale(db, s.sale_id, { deviceId: ids.otherTill! })).reason).toBe("not_this_shop");
    const r = await payouts.refundSale(db, s.sale_id, { deviceId: ids.till! });
    expect(r).toMatchObject({ ok: true, balance_kobo: 1_000_000 });
    expect((await payouts.refundSale(db, s.sale_id, { deviceId: ids.till! })).duplicate).toBe(true);
    const { data: msgs } = await db.from("sms_logs").select("type, message").eq("school_id", ids.school).eq("type", "refund");
    expect(msgs).toHaveLength(1);
    expect(msgs![0]!.message).toContain("Ada Obi's ₦1,000 purchase at Tuck shop was refunded");
  });

  it("settles the vendor with TapIn's fee and the school's commission; approved then marked paid", async () => {
    await sale();
    await sale();
    expect((await payouts.settleVendor(db, ids.vendor!)).reason).toBe("no_bank_account");
    expect(await payouts.saveBankAccount(db, { schoolId: ids.school!, owner: "vendor", vendorId: ids.vendor!, bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", accountName: "Tuck Shop Ltd" })).toMatchObject({ ok: true });
    const r = await payouts.settleVendor(db, ids.vendor!);
    expect(r).toMatchObject({ ok: true, gross_kobo: 200_000, fee_kobo: 5_000, commission_kobo: 10_000, net_kobo: 185_000 });
    ids.settlement = String(r.payout_id);
    expect(await wal("vendor", "vendor_id", ids.vendor!)).toEqual({ balance: 200_000, held: 200_000 });
    expect((await payouts.decidePayout(db, ids.settlement, "paid", null, "OPAY-T-1")).reason).toBe("not_approved");
    expect((await payouts.decidePayout(db, ids.settlement, "approve", null)).ok).toBe(true);
    expect((await payouts.decidePayout(db, ids.settlement, "paid", null, "OPAY-T-1")).ok).toBe(true);
    expect((await payouts.decidePayout(db, ids.settlement, "paid", null, "OPAY-T-1")).duplicate).toBe(true);
    expect(await wal("vendor", "vendor_id", ids.vendor!)).toEqual({ balance: 0, held: 0 });
    const { data: msg } = await db.from("sms_logs").select("message, phone").eq("type", "vendor_paid").eq("school_id", ids.school);
    expect(msg).toEqual([{ phone: VENDOR_PHONE, message: "TapIn has paid ₦1,850 to your bank account ****6789 for sales at Tuck shop." }]);
  });

  it("WITHDRAW on WhatsApp: asks for a bank account, then the amount, then YES; the school is told", async () => {
    expect((await answer(db, PHONE, "WITHDRAW")).reply).toMatch(/first add your bank account in the parent portal/);
    await payouts.saveBankAccount(db, { schoolId: ids.school!, owner: "guardian", guardianId: ids.guardian!, bankCode: "057", bankName: "Zenith Bank", accountNumber: "9876543210", accountName: "Ngozi Obi" });
    expect((await answer(db, PHONE, "WITHDRAW")).reply).toBe("Ada has ₦8,000 available. How much should we pay to your bank account? Reply an amount (e.g. 2000) or ALL.");
    expect((await answer(db, PHONE, "50000")).reply).toMatch(/^That's more than Ada has/);
    expect((await answer(db, PHONE, "3000")).reply).toBe("Withdraw ₦3,000 from Ada's wallet to Zenith Bank ****3210 (Ngozi Obi)? Reply YES to confirm.");
    expect((await answer(db, PHONE, "YES")).reply).toMatch(/^Done\. ₦3,000 from Ada's wallet will be paid to Zenith Bank \*\*\*\*3210 once the school approves it/);
    expect(await wal("student", "student_id", ids.ada!)).toEqual({ balance: 800_000, held: 300_000 });
    const { data: note } = await db.from("notifications").select("message").eq("school_id", ids.school).eq("kind", "wallet");
    expect(note?.some((x) => x.message.includes("Ngozi Obi asked to withdraw ₦3,000 from Ada Obi's wallet"))).toBe(true);
    expect((await answer(db, PHONE, "WITHDRAW")).reply).toMatch(/Ada has ₦5,000 available/);
    expect((await answer(db, PHONE, "all")).reply).toMatch(/Withdraw ₦5,000/);
    expect((await answer(db, PHONE, "YES")).reply).toBe("There's already a payout waiting. It needs to be paid or cancelled first.");
  });

  it("a cancelled withdrawal gives the money back; a paid one tells the parent", async () => {
    const { data: open } = await db.from("payouts").select("id").eq("student_id", ids.ada).eq("status", "pending_approval").single();
    expect((await payouts.decidePayout(db, open!.id, "cancel", null, null, "Wrong amount")).ok).toBe(true);
    expect(await wal("student", "student_id", ids.ada!)).toEqual({ balance: 800_000, held: 0 });
    const r = await payouts.requestWithdrawal(db, { studentId: ids.ada!, guardianId: ids.guardian!, amountKobo: 200_000 });
    expect(r.ok).toBe(true);
    await payouts.decidePayout(db, String(r.payout_id), "approve", null);
    await payouts.decidePayout(db, String(r.payout_id), "paid", null, "OPAY-T-2");
    expect(await wal("student", "student_id", ids.ada!)).toEqual({ balance: 600_000, held: 0 });
    const { data: msg } = await db.from("sms_logs").select("message").eq("type", "withdrawal").eq("school_id", ids.school);
    expect(msg?.[0]?.message).toBe("₦2,000 from Ada Obi's TapIn wallet has been paid to your bank account ****3210.");
  });

  it("end-of-term notice goes to parents of children with money", async () => {
    expect(await payouts.queueWalletNotices(db, ids.school!)).toBe(1);
    expect(await payouts.queueWalletNotices(db, ids.school!)).toBe(0); // once a day
  });

  it("the statement lists sales, the refund and the payout", async () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
    const st = await payouts.vendorStatement(db, ids.vendor!, today, today);
    expect(st?.csv).toMatch(/,sale,Meat pie,1000\.00,/);
    expect(st?.csv).toMatch(/,refund,Meat pie,-1000\.00,/);
    expect(st?.csv).toMatch(/,payout,"Paid ₦1,850 to bank \(ref OPAY-T-1\); fees ₦150",-2000\.00,0\.00/);
  });

  it("the books check: balanced ledger; a wrong Flutterwave balance alerts TapIn", async () => {
    const alerts: string[] = [];
    const alert = async (t: string) => { alerts.push(t); return true; };
    const pool = Number((await db.rpc("ledger_pool")).data);
    const ok = await payouts.reconcile(db, { source: "manual", opayBalanceKobo: pool, alert, note: "integration-test" });
    expect(ok.status).toBe("ok");
    const bad = await payouts.reconcile(db, { source: "manual", opayBalanceKobo: pool - 100, alert, note: "integration-test" });
    expect(bad).toMatchObject({ status: "mismatch", differenceKobo: -100 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/MISMATCH/);
    await db.from("reconciliations").delete().eq("note", "integration-test");
  });

  it("the browser can't read account numbers, payouts or reconciliations", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("bank_accounts").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await anon.from("payouts").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await anon.from("reconciliations").select("id").limit(1)).data ?? []).toHaveLength(0);
    expect((await anon.rpc("payout_decide", { p_payout: ids.settlement, p_action: "cancel" })).error).not.toBeNull();
    const { data: row } = await db.from("bank_accounts").select("account_number_enc, account_last4").eq("vendor_id", ids.vendor).single();
    expect(row?.account_number_enc).not.toContain("0123456789");
    expect(row?.account_last4).toBe("6789");
  });

  it("the books still balance", async () => {
    expect(await wallet.audit(ids.school, db)).toMatchObject({ ledger_sum_kobo: 0, unbalanced: 0, wallet_mismatches: 0 });
  });
});
