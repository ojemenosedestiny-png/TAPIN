import { describe, expect, it } from "vitest";
import {
  FEE_PAY_REF, billText, billVars, daysUntil, feeAmountProblem, feeLedgerReference, feeReceiptText, feeReceiptVars, feeStatusLine,
  newFeePaymentReference, owingKobo, payUrl, reminderKind, reminderText,
} from "@/lib/fees";

describe("online fee payments", () => {
  it("makes a reference Flutterwave and the ledger can't confuse with anything else", () => {
    const ref = newFeePaymentReference();
    expect(ref).toMatch(FEE_PAY_REF);
    expect(newFeePaymentReference()).not.toBe(ref);
    expect(feeLedgerReference(ref)).toBe(`fee:${ref}`);
    expect(FEE_PAY_REF.test("TAPIN-TOP-1A2B3C4D5E6F")).toBe(false);
  });

  it("takes any amount from ₦1,000 up to what's owed", () => {
    expect(feeAmountProblem(100_000, 15_000_000)).toBeNull();
    expect(feeAmountProblem(15_000_000, 15_000_000)).toBeNull();
    expect(feeAmountProblem(99_999, 15_000_000)).toMatch(/smallest/);
    expect(feeAmountProblem(15_000_001, 15_000_000)).toMatch(/most you can pay is ₦150,000/);
    expect(feeAmountProblem(0, 15_000_000)).not.toBeNull();
    expect(feeAmountProblem(50_000, 0)).toMatch(/Nothing is owed/);
    // Less than ₦1,000 left: that last amount can be paid.
    expect(feeAmountProblem(50_000, 50_000)).toBeNull();
    expect(feeAmountProblem(40_000, 50_000)).toMatch(/smallest payment is ₦500/);
  });

  it("works out what's owed, never below zero", () => {
    expect(owingKobo({ total_kobo: "15000000", paid_kobo: 5_000_000 })).toBe(10_000_000);
    expect(owingKobo({ total_kobo: 100, paid_kobo: 500 })).toBe(0);
  });

  it("reminds 7 days before, on the day, then every week after", () => {
    expect(daysUntil("2027-01-15", "2027-01-08")).toBe(7);
    expect(reminderKind("2027-01-15", "2027-01-08")).toBe("soon");
    expect(reminderKind("2027-01-15", "2027-01-09")).toBeNull();
    expect(reminderKind("2027-01-15", "2027-01-15")).toBe("due");
    expect(reminderKind("2027-01-15", "2027-01-16")).toBeNull();
    expect(reminderKind("2027-01-15", "2027-01-22")).toBe("overdue");
    expect(reminderKind("2027-01-15", "2027-01-29")).toBe("overdue");
    expect(reminderKind("2027-01-15", "2027-01-01")).toBeNull();
    expect(reminderKind("2027-03-01", "2027-02-22")).toBe("soon"); // across a month end
  });

  it("writes the bill, reminder and receipt messages", () => {
    const m = { child: "Ada", term: "First Term", school: "Bright Stars", owingKobo: 15_500_000, dueOn: "2027-01-15", url: payUrl("0123456789abcdef", "https://x.test") };
    expect(m.url).toBe("https://x.test/pay/0123456789abcdef");
    expect(billVars(m)).toEqual({ 1: "Ada", 2: "First Term", 3: "₦155,000 by 15 January 2027", 4: m.url });
    expect(billText(m)).toContain("₦155,000, due by 15 January 2027");
    expect(reminderText(m, "due")).toContain("are due today");
    expect(reminderText(m, "overdue")).toContain("were due on 15 January 2027");
    const r = { child: "Ada", term: "First Term", school: "Bright Stars", paidKobo: 5_000_000, owingKobo: 0, reference: "TAPIN-FEE-1A2B3C4D5E6F" };
    expect(feeReceiptVars(r)).toEqual({ 1: "Ada", 2: "₦50,000", 3: "nothing, fully paid", 4: "Bright Stars" });
    expect(feeReceiptText(r)).toContain("fully paid");
    expect(feeReceiptText({ ...r, owingKobo: 100 })).toContain("Still owing: ₦1.");
  });

  it("answers a parent's fees question with the balance and pay link", () => {
    const base = { first: "Ada", term: "First Term", totalKobo: 15_500_000, dueOn: "2027-01-15", url: "https://x.test/pay/c" };
    expect(feeStatusLine({ ...base, paidKobo: 5_000_000 })).toBe("Ada (First Term): ₦105,000 owing (₦50,000 paid), due 15 January 2027. Pay any amount here: https://x.test/pay/c");
    expect(feeStatusLine({ ...base, paidKobo: 15_500_000 })).toContain("fully paid");
    expect(feeStatusLine({ ...base, paidKobo: 0, cancelled: true })).toContain("cancelled");
  });
});
