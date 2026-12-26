import { describe, expect, it } from "vitest";
import { NO_FEE, feeRuleFrom, feeRuleText, paymentFeeKobo } from "@/lib/payment-fee";
import { topupLinkText } from "@/lib/topups";

const RULE = { bps: 150, capKobo: 200_000 }; // 1.5%, up to ₦2,000

/** What Flutterwave keeps of a charge: its rate, up to the cap. */
const flutterwaveTakes = (chargeKobo: number) => Math.min(chargeKobo * RULE.bps / 10_000, RULE.capKobo);

describe("payment fee", () => {
  it("adds just enough that the full amount is left after Flutterwave's cut", () => {
    for (const base of [10_000, 100_000, 500_000, 2_345_678, 5_000_000]) {
      const fee = paymentFeeKobo(base, RULE);
      expect(fee).toBeGreaterThan(0);
      expect(base + fee - flutterwaveTakes(base + fee)).toBeGreaterThanOrEqual(base);
      expect(base + (fee - 1) - flutterwaveTakes(base + fee - 1)).toBeLessThan(base); // and not a kobo more
    }
    expect(paymentFeeKobo(500_000, RULE)).toBe(7_615); // ₦5,000 → ₦76.15
  });

  it("never more than the cap; no cap when it's 0", () => {
    expect(paymentFeeKobo(50_000_000, RULE)).toBe(200_000); // ₦500,000 → ₦2,000
    expect(paymentFeeKobo(50_000_000, { bps: 150, capKobo: 0 })).toBe(761_422);
  });

  it("nothing when the rate is 0 or the amount isn't positive", () => {
    expect(paymentFeeKobo(500_000, NO_FEE)).toBe(0);
    expect(paymentFeeKobo(0, RULE)).toBe(0);
    expect(paymentFeeKobo(-5, RULE)).toBe(0);
  });

  it("reads the rule from settings; missing or odd values mean no fee", () => {
    expect(feeRuleFrom({ flw_fee_bps: 150, flw_fee_cap_kobo: "200000" })).toEqual(RULE);
    expect(feeRuleFrom({})).toEqual(NO_FEE);
    expect(feeRuleFrom(null)).toEqual(NO_FEE);
    expect(feeRuleFrom({ flw_fee_bps: 0, flw_fee_cap_kobo: 200000 })).toEqual(NO_FEE);
    expect(feeRuleText(RULE)).toBe("1.5%, up to ₦2,000");
    expect(feeRuleText(NO_FEE)).toBe("No payment fee");
  });

  it("the WhatsApp link says what the parent pays and that the child gets the full amount", () => {
    const text = topupLinkText({ first: "Ada", amountKobo: 500_000, url: "https://checkout.flutterwave.com/x", feeKobo: 7_615 });
    expect(text).toContain("You'll pay ₦5,076.15 (₦5,000 + ₦76.15 payment fee). Ada gets the full ₦5,000.");
    expect(topupLinkText({ first: "Ada", amountKobo: 500_000, url: "u" })).not.toContain("payment fee");
  });
});
