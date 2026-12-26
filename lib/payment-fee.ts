/**
 * The payment fee a parent pays on top of an online payment, so that after Flutterwave takes its cut the full amount
 * reaches the wallet or bill (and TapIn's pooled balance matches the books).
 * Flutterwave keeps a percentage of what is charged, up to a cap. To be left with `base`, the charge must be
 * base / (1 - rate): the fee is that minus base, rounded up to the kobo, and never more than the cap.
 * The rate and cap are set on Platform → Billing. A rate of 0 adds nothing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type FeeRule = { bps: number; capKobo: number };

export const NO_FEE: FeeRule = { bps: 0, capKobo: 0 };

/** The fee on a payment of `baseKobo`. A cap of 0 means no cap. */
export function paymentFeeKobo(baseKobo: number, rule: FeeRule): number {
  if (!(baseKobo > 0) || !(rule.bps > 0) || rule.bps >= 10_000) return 0;
  const fee = Math.ceil((baseKobo * rule.bps) / (10_000 - rule.bps));
  return rule.capKobo > 0 ? Math.min(fee, rule.capKobo) : fee;
}

/** "1.5%, up to ₦2,000" */
export function feeRuleText(rule: FeeRule): string {
  if (!(rule.bps > 0)) return "No payment fee";
  const pct = `${(rule.bps / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}%`;
  return rule.capKobo > 0 ? `${pct}, up to ₦${(rule.capKobo / 100).toLocaleString("en-NG")}` : pct;
}

/** The current rule. Anything unreadable (for example before the database update) means no fee, as before. */
export async function loadFeeRule(db: SupabaseClient): Promise<FeeRule> {
  const { data, error } = await db.from("platform_settings").select("flw_fee_bps, flw_fee_cap_kobo").eq("id", true).maybeSingle();
  return error ? NO_FEE : feeRuleFrom(data);
}

/** The rule from a platform_settings row already loaded (missing columns mean no fee). */
export function feeRuleFrom(row: { flw_fee_bps?: unknown; flw_fee_cap_kobo?: unknown } | null | undefined): FeeRule {
  const bps = Number(row?.flw_fee_bps), capKobo = Number(row?.flw_fee_cap_kobo);
  return Number.isFinite(bps) && bps > 0 && bps < 10_000 ? { bps, capKobo: Number.isFinite(capKobo) && capKobo > 0 ? capKobo : 0 } : NO_FEE;
}
