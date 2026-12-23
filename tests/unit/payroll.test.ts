import { describe, expect, it } from "vitest";
import {
  adjustmentSchema, approvalText, canDecideExpense, categorySchema, categoryTotals, componentAmount, componentSchema, componentTotals, expenseSchema,
  monthEnd, monthLabel, monthStart, narration, payslipText, receiptExt, receiptLooksRight, runMonths, seesPay, workOutPay, type PayComponent,
} from "@/lib/payroll";
import { canAccess, canAccessAs } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { FEATURE_PLAN, SCHOOL_FEATURES } from "@/lib/plans";
import { MESSAGE_KINDS } from "@/lib/whatsapp-templates";
import { BACKUP_TABLES } from "@/lib/backup";

const comp = (o: Partial<PayComponent> & Pick<PayComponent, "name" | "kind" | "calc">): PayComponent =>
  ({ id: o.name.toLowerCase(), default_kobo: 0, default_bps: 0, sort: 0, active: true, ...o });
const HOUSING = comp({ name: "Housing", kind: "allowance", calc: "percent", default_bps: 2000, sort: 1 });
const TRANSPORT = comp({ name: "Transport", kind: "allowance", calc: "fixed", default_kobo: 1_000_000, sort: 2 });
const TAX = comp({ name: "Tax", kind: "deduction", calc: "fixed", default_kobo: 500_000, sort: 3 });
const OFF = { pension_on: false, pension_employee_bps: 800, pension_employer_bps: 1000 };

describe("working out pay", () => {
  it("basic only", () => {
    expect(workOutPay({ basicKobo: 10_000_000, components: [], own: {}, settings: OFF })).toEqual({ items: [], gross: 10_000_000, deductions: 0, net: 10_000_000, employerPension: 0 });
  });

  it("defaults, a person's own amounts and deductions", () => {
    const w = workOutPay({ basicKobo: 10_000_000, components: [HOUSING, TRANSPORT, TAX], own: { transport: 2_000_000 }, settings: OFF });
    expect(w.items).toEqual([
      { name: "Housing", kind: "allowance", kobo: 2_000_000 },
      { name: "Transport", kind: "allowance", kobo: 2_000_000 },
      { name: "Tax", kind: "deduction", kobo: 500_000 },
    ]);
    expect(w.gross).toBe(14_000_000);
    expect(w.deductions).toBe(500_000);
    expect(w.net).toBe(13_500_000);
  });

  it("an own figure of 0 means none, and switched-off components are ignored", () => {
    const w = workOutPay({ basicKobo: 10_000_000, components: [HOUSING, { ...TAX, active: false }], own: { housing: 0 }, settings: OFF });
    expect(w.items).toEqual([]);
    expect(w.net).toBe(10_000_000);
  });

  it("pension on basic, housing and transport only", () => {
    const bonus = comp({ name: "Responsibility", kind: "allowance", calc: "fixed", default_kobo: 3_000_000 });
    const w = workOutPay({ basicKobo: 10_000_000, components: [HOUSING, TRANSPORT, bonus], own: {}, settings: { ...OFF, pension_on: true } });
    // base = 100,000 + 20,000 + 10,000 = 130,000 naira
    expect(w.items.find((i) => i.name === "Pension (employee)")?.kobo).toBe(1_040_000);
    expect(w.employerPension).toBe(1_300_000);
    expect(w.net).toBe(w.gross - 1_040_000);
  });

  it("one-off changes", () => {
    const w = workOutPay({ basicKobo: 5_000_000, components: [], own: {}, settings: OFF, adjustments: [{ label: "Overtime", kind: "bonus", kobo: 700_000 }, { label: "Advance", kind: "deduction", kobo: 200_000 }] });
    expect(w).toMatchObject({ gross: 5_700_000, deductions: 200_000, net: 5_500_000 });
  });

  it("percentages round to the kobo and are capped at 100%", () => {
    expect(componentAmount({ calc: "percent", default_kobo: 0, default_bps: 1250 }, 1_234_567, undefined)).toBe(154_321);
    expect(componentAmount({ calc: "percent", default_kobo: 0, default_bps: 0 }, 1_000_000, 50_000)).toBe(1_000_000);
    expect(componentAmount({ calc: "fixed", default_kobo: 100, default_bps: 0 }, 0, -5)).toBe(0);
  });
});

describe("months", () => {
  it("parses and labels", () => {
    expect(monthStart("2027-01")).toBe("2027-01-01");
    expect(monthStart("2027-13")).toBeNull();
    expect(monthStart("2027-1")).toBeNull();
    expect(monthEnd("2028-02-01")).toBe("2028-02-29");
    expect(monthEnd("2027-12-01")).toBe("2027-12-31");
    expect(monthLabel("2027-01-01")).toBe("January 2027");
    expect(runMonths("2027-01-15")).toEqual(["2026-12-01", "2027-01-01", "2027-02-01"]);
  });
});

describe("forms", () => {
  it("allowances and deductions", () => {
    expect(componentSchema.parse({ name: "Housing", kind: "allowance", calc: "percent", amount: "20" })).toMatchObject({ default_bps: 2000, default_kobo: 0 });
    expect(componentSchema.parse({ name: "Tax", kind: "deduction", calc: "fixed", amount: "5,000" })).toMatchObject({ default_kobo: 500_000, default_bps: 0 });
    expect(componentSchema.parse({ name: "Loan", kind: "deduction", calc: "fixed", amount: "" })).toMatchObject({ default_kobo: 0 });
    expect(componentSchema.safeParse({ name: "Housing", kind: "allowance", calc: "percent", amount: "120" }).success).toBe(false);
    expect(componentSchema.safeParse({ name: "H", kind: "allowance", calc: "fixed", amount: "1" }).success).toBe(false);
    expect(componentSchema.safeParse({ name: "Bonus", kind: "gift", calc: "fixed", amount: "1" }).success).toBe(false);
  });

  it("one-off changes need a reason and an amount", () => {
    expect(adjustmentSchema.parse({ label: "Overtime", kind: "bonus", amount: "2500" })).toEqual({ label: "Overtime", kind: "bonus", amount: 250_000 });
    expect(adjustmentSchema.safeParse({ label: "Overtime", kind: "bonus", amount: "0" }).success).toBe(false);
    expect(adjustmentSchema.safeParse({ label: "", kind: "bonus", amount: "10" }).success).toBe(false);
  });

  it("categories", () => {
    expect(categorySchema.safeParse(["Fuel", "fuel"]).success).toBe(false);
    expect(categorySchema.safeParse([]).success).toBe(false);
    expect(categorySchema.safeParse(["Fuel", "Repairs"]).success).toBe(true);
  });

  it("expenses", () => {
    expect(expenseSchema.parse({ spent_on: "2027-01-10", category: "Fuel", amount: "₦12,500.50", description: "Diesel for the generator" })).toMatchObject({ amount: 1_250_050 });
    expect(expenseSchema.safeParse({ spent_on: "2027-01-10", category: "Fuel", amount: "0", description: "Diesel" }).success).toBe(false);
    expect(expenseSchema.safeParse({ spent_on: "10/01/2027", category: "Fuel", amount: "10", description: "Diesel" }).success).toBe(false);
  });

  it("receipts must be what they say they are", () => {
    expect(receiptExt("application/pdf")).toBe("pdf");
    expect(receiptExt("text/html")).toBeNull();
    expect(receiptLooksRight("application/pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(true);
    expect(receiptLooksRight("image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(receiptLooksRight("image/png", new Uint8Array([0x3c, 0x68, 0x74, 0x6d]))).toBe(false);
    expect(receiptLooksRight("image/webp", new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe(true);
  });
});

describe("who may do what", () => {
  it("only the Director and Accountant see pay, admins only when allowed", () => {
    expect(seesPay("director", false)).toBe(true);
    expect(seesPay("accountant", false)).toBe(true);
    expect(seesPay("school_admin", false)).toBe(false);
    expect(seesPay("school_admin", true)).toBe(true);
    expect(seesPay("teacher", true)).toBe(false);
    expect(seesPay("nurse", true)).toBe(false);
  });

  it("expense approval: Director always, Accountant up to the limit", () => {
    expect(canDecideExpense("director", 99_000_000, null)).toBe(true);
    expect(canDecideExpense("accountant", 100, null)).toBe(false);
    expect(canDecideExpense("accountant", 1_000_000, 1_000_000)).toBe(true);
    expect(canDecideExpense("accountant", 1_000_001, 1_000_000)).toBe(false);
    expect(canDecideExpense("school_admin", 1, 1_000_000)).toBe(false);
  });

  it("areas", () => {
    expect(canAccess("accountant", "payroll")).toBe(true);
    expect(canAccess("director", "payroll")).toBe(true);
    for (const r of ["teacher", "nurse", "cashier", "transport"] as const) {
      expect(canAccess(r, "payroll")).toBe(false);
      expect(canAccess(r, "expenses")).toBe(true);
      expect(canAccess(r, "my-pay")).toBe(true);
    }
    expect(canAccess("super_admin", "payroll")).toBe(false);
    expect(canAccessAs("director", "payroll", "church")).toBe(false);
    expect(canAccessAs("director", "payroll", "organisation")).toBe(false);
  });

  it("the Payroll menu item is only for those who see pay", () => {
    const item = navFor("school_admin").find((i) => i.href === "/payroll");
    expect(item?.payOnly).toBe(true);
    expect(navFor("teacher").some((i) => i.href === "/payroll")).toBe(false);
    expect(navFor("teacher").some((i) => i.href === "/my-pay")).toBe(true);
  });

  it("is a Premium school feature", () => {
    expect(FEATURE_PLAN.payroll).toBe("premium");
    expect(FEATURE_PLAN.expenses).toBe("premium");
    expect(SCHOOL_FEATURES).toContain("payroll");
  });

  it("messages, backups", () => {
    expect(MESSAGE_KINDS.map((k) => k.type)).toEqual(expect.arrayContaining(["payslip", "payroll_approval"]));
    const names = BACKUP_TABLES.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["payroll_runs", "payroll_lines", "staff_pay", "expenses"]));
    expect(names).not.toContain("payslip_links");
  });
});

describe("words and files", () => {
  it("the payslip message carries only the person's own net pay and link", () => {
    const t = payslipText({ name: "Ada", month: "January 2027", net: 13_500_000, school: "Emerald School", url: "https://x.test/payslip/abc" });
    expect(t).toContain("₦135,000");
    expect(t).toContain("https://x.test/payslip/abc");
    expect(t).toContain("30 days");
    expect(approvalText({ month: "January 2027", staff: 12, net: 99_000_000, school: "Emerald", url: "u" })).toContain("12 staff");
  });

  it("narration is short and plain", () => {
    expect(narration("St. Mary's (Lekki) School & College", "2027-01-01")).toBe("St Marys Lekki School College");
    expect(narration("A", "2027-01-01")).toBe("A salary January 2027");
  });

  it("totals by item and by category", () => {
    const totals = componentTotals([
      { basic_kobo: 100, items: [{ name: "Housing", kind: "allowance", kobo: 20 }, { name: "Tax", kind: "deduction", kobo: 5 }], adjustments: [{ label: "x", kind: "bonus", kobo: 7 }] },
      { basic_kobo: 200, items: [{ name: "Housing", kind: "allowance", kobo: 40 }], adjustments: [] },
    ]);
    expect(totals).toEqual([
      { name: "Basic", kind: "basic", kobo: 300 },
      { name: "Housing", kind: "allowance", kobo: 60 },
      { name: "One-off additions", kind: "allowance", kobo: 7 },
      { name: "Tax", kind: "deduction", kobo: 5 },
    ]);
    expect(categoryTotals([{ category: "Fuel", amount_kobo: 5 }, { category: "Food", amount_kobo: 9 }, { category: "Fuel", amount_kobo: 6 }]))
      .toEqual([{ category: "Fuel", kobo: 11, count: 2 }, { category: "Food", kobo: 9, count: 1 }]);
  });
});
