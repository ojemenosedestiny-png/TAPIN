import { describe, expect, it } from "vitest";
import { feeAdjustSchema, feeDiscountSchema, feeItemSchema, feePaymentSchema, feeTermSchema } from "@/lib/validation";

const ID = "6f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f";

describe("fee forms", () => {
  it("reads naira amounts the way an office types them, into kobo", () => {
    const amount = (a: string) => feeItemSchema.safeParse({ term_id: ID, class_id: "", kind: "tuition", label: "Tuition", amount: a });
    expect(amount("150,000").data?.amount).toBe(15_000_000);
    expect(amount("₦ 2,500.5").data?.amount).toBe(250_050);
    expect(amount("75000.25").data?.amount).toBe(7_500_025);
    for (const bad of ["", "0", "-500", "12.345", "abc", "1e6"]) expect(amount(bad).success).toBe(false);
  });

  it("a fee for every class has no class", () => {
    const r = feeItemSchema.parse({ term_id: ID, class_id: "", kind: "extra", label: "PTA levy", amount: "5000" });
    expect(r.class_id).toBeNull();
    expect(feeItemSchema.parse({ term_id: ID, class_id: ID, kind: "extra", label: "Bus", amount: "5000" }).class_id).toBe(ID);
  });

  it("a term needs a name and a real due date", () => {
    expect(feeTermSchema.safeParse({ name: "First term 2027", due_on: "2027-01-20" }).success).toBe(true);
    expect(feeTermSchema.safeParse({ name: "T", due_on: "2027-01-20" }).success).toBe(false);
    expect(feeTermSchema.safeParse({ name: "First term", due_on: "20/01/2027" }).success).toBe(false);
  });

  it("office payments are cash, bank transfer or POS, never online", () => {
    expect(feePaymentSchema.safeParse({ bill_id: ID, method: "cash", amount: "20,000" }).success).toBe(true);
    expect(feePaymentSchema.safeParse({ bill_id: ID, method: "opay", amount: "20,000" }).success).toBe(false);
    expect(feePaymentSchema.safeParse({ bill_id: ID, method: "pos", amount: "20,000", note: "x".repeat(201) }).success).toBe(false);
  });

  it("an adjustment is a charge or a reduction", () => {
    expect(feeAdjustSchema.parse({ bill_id: ID, label: "Lost book", direction: "charge", amount: "3,000" }).amount).toBe(300_000);
    expect(feeAdjustSchema.safeParse({ bill_id: ID, label: "Lost book", direction: "refund", amount: "3,000" }).success).toBe(false);
  });

  it("a discount is a whole percentage or a naira amount, not both", () => {
    expect(feeDiscountSchema.parse({ student_id: ID, type: "percent", value: "10", reason: "Sibling" }))
      .toEqual({ student_id: ID, percent: 10, amount_kobo: null, reason: "Sibling" });
    expect(feeDiscountSchema.parse({ student_id: ID, type: "amount", value: "20,000", reason: "Staff child" }))
      .toEqual({ student_id: ID, percent: null, amount_kobo: 2_000_000, reason: "Staff child" });
    for (const value of ["0", "101", "12.5", "ten"]) {
      expect(feeDiscountSchema.safeParse({ student_id: ID, type: "percent", value, reason: "Sibling" }).success).toBe(false);
    }
    expect(feeDiscountSchema.safeParse({ student_id: ID, type: "amount", value: "0", reason: "Sibling" }).success).toBe(false);
  });
});
