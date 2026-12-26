/**
 * Fees 9c against a real Supabase project: fee money paid out to the school's bank account.
 * A throwaway school, cleaned up afterwards. No money moves (payouts are marked by hand, as TapIn does).
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/fees-payouts.test.ts
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const ids: Record<string, string> = {};
let db: SupabaseClient;
let payouts: typeof import("@/lib/payouts-server");
let wallet: typeof import("@/lib/wallet");
const alerts: string[] = [];
const alert = async (t: string) => { alerts.push(t); return true; };
let n = 0;

async function balances() {
  const { data } = await db.from("wallets").select("kind, balance_kobo, held_kobo").eq("school_id", ids.school);
  const of = (k: string) => data?.find((w) => w.kind === k);
  return {
    feesAvailable: Number(of("school_fees")?.balance_kobo ?? 0) - Number(of("school_fees")?.held_kobo ?? 0),
    feesBalance: Number(of("school_fees")?.balance_kobo ?? 0),
    clearing: Number(of("clearing")?.balance_kobo ?? 0),
    tapin: Number(of("tapin_fees")?.balance_kobo ?? 0),
  };
}
/** Fee money arriving the way an online payment does: clearing (the Flutterwave account) to the school's fee wallet. */
async function collect(kobo: number) {
  const [clearing, fees] = await Promise.all([wallet.ensureWallet(ids.school, "clearing", {}, db), wallet.ensureWallet(ids.school, "school_fees", {}, db)]);
  const r = await wallet.post({ school: ids.school, reference: `fee:test-${Date.now()}-${n++}`, kind: "fee_payment", lines: wallet.transfer(clearing, fees, kobo) }, db);
  if (!r.ok) throw new Error(r.reason);
}
const bank = (accountNumber: string) =>
  payouts.saveBankAccount(db, { schoolId: ids.school, owner: "school", bankCode: "058", bankName: "GTBank", accountNumber, accountName: "Bright Stars School" });

describe.skipIf(!enabled)("fees: payouts to the school", () => {
  beforeAll(async () => {
    process.env.BANK_DATA_KEY ||= randomBytes(32).toString("base64");
    payouts = await import("@/lib/payouts-server");
    wallet = await import("@/lib/wallet");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { data, error } = await db.from("schools").insert({ name: `fees-payout-test-${Date.now()}` }).select("id").single();
    if (error) throw new Error(error.message);
    ids.school = data.id as string;
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  }, 90_000);

  it("needs the school's bank account, and something to pay", async () => {
    expect(await payouts.requestFeesPayout(db, ids.school, null, alert)).toMatchObject({ ok: false, reason: "no_bank_account" });
    expect(await bank("0123456789")).toMatchObject({ ok: true });
    const { data } = await db.from("bank_accounts").select("owner, vendor_id, guardian_id, account_last4, status").eq("school_id", ids.school);
    expect(data).toEqual([{ owner: "school", vendor_id: null, guardian_id: null, account_last4: "6789", status: "active" }]);
    expect(await payouts.requestFeesPayout(db, ids.school, null, alert)).toMatchObject({ ok: false, reason: "nothing_to_pay" });
    expect(alerts).toHaveLength(0);
  });

  it("pays out the whole balance less TapIn's fee, held until TapIn sends it, one at a time", async () => {
    await collect(10_000_000);
    await db.from("wallet_settings").upsert({ school_id: ids.school, fees_tapin_bps: 150 }, { onConflict: "school_id" });
    const r = await payouts.requestFeesPayout(db, ids.school, null, alert);
    expect(r).toMatchObject({ ok: true, gross_kobo: 10_000_000, fee_kobo: 150_000, net_kobo: 9_850_000, account_last4: "6789" });
    ids.payout = String(r.payout_id);
    const { data: p } = await db.from("payouts").select("kind, status, approved_at").eq("id", ids.payout).single();
    expect(p).toMatchObject({ kind: "school_fees", status: "approved" });
    expect(p?.approved_at).not.toBeNull();
    expect((await balances()).feesAvailable).toBe(0);
    expect(alerts[0]).toContain("₦98,500 to GTBank ****6789");
    await collect(500_000); // more fees arrive meanwhile
    expect(await payouts.requestFeesPayout(db, ids.school, null, alert)).toMatchObject({ ok: false, reason: "already_open" });
    expect(await bank("1111111111")).toMatchObject({ ok: false }); // the account can't change under a waiting payout
  });

  it("a failed transfer puts the money back; a sent one completes it and tells the school", async () => {
    expect((await payouts.decidePayout(db, ids.payout, "failed", null, null, "Wrong account")).ok).toBe(true);
    expect((await balances()).feesAvailable).toBe(10_500_000);

    await db.from("wallet_settings").update({ fees_tapin_bps: 0 }).eq("school_id", ids.school);
    const r = await payouts.requestFeesPayout(db, ids.school, null, alert);
    expect(r).toMatchObject({ ok: true, gross_kobo: 10_500_000, fee_kobo: 0, net_kobo: 10_500_000 });
    const before = await balances();
    expect((await payouts.decidePayout(db, String(r.payout_id), "paid", null, "OPAY-FEE-1")).ok).toBe(true);
    expect((await payouts.decidePayout(db, String(r.payout_id), "paid", null, "OPAY-FEE-1")).duplicate).toBe(true);
    const after = await balances();
    expect([after.feesBalance, after.feesAvailable]).toEqual([0, 0]);
    expect(after.clearing - before.clearing).toBe(10_500_000); // left the Flutterwave account
    expect(after.tapin).toBe(0);
    const { data: notes } = await db.from("notifications").select("kind, message").eq("school_id", ids.school).eq("kind", "fees");
    expect(notes?.[0]?.message).toContain("₦105,000 of school fees to your bank account ****6789");
    const { data: audit } = await db.rpc("ledger_audit", { p_school: ids.school });
    expect(audit).toMatchObject({ ledger_sum_kobo: 0, unbalanced: 0, wallet_mismatches: 0 });
  });

  it("TapIn's fee lands in its fee wallet when it's set", async () => {
    await collect(2_000_000);
    await db.from("wallet_settings").update({ fees_tapin_bps: 1000 }).eq("school_id", ids.school);
    const r = await payouts.requestFeesPayout(db, ids.school, null, alert);
    expect(r).toMatchObject({ ok: true, fee_kobo: 200_000, net_kobo: 1_800_000 });
    await payouts.decidePayout(db, String(r.payout_id), "paid", null, "OPAY-FEE-2");
    expect((await balances()).tapin).toBe(200_000);
  });

  it("signed-out visitors see no bank accounts or payouts; a school has one active account", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("bank_accounts").select("id").eq("school_id", ids.school)).data ?? []).toEqual([]);
    expect((await anon.from("payouts").select("id").eq("school_id", ids.school)).data ?? []).toEqual([]);
    const { error } = await db.from("bank_accounts").insert({
      school_id: ids.school, owner: "school", vendor_id: null, guardian_id: null, bank_code: "058", bank_name: "GTBank", account_name: "Second",
      account_last4: "0000", account_number_enc: `v1:${"A".repeat(60)}`,
    });
    expect(error).not.toBeNull(); // one active school account
  });
});
