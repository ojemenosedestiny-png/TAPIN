/**
 * Payroll and expenses: the sums and the words (no database here, so it's easy to test).
 * Money is whole kobo throughout. TapIn works out pay and keeps the record; it never moves the money.
 */
import { z } from "zod";
import { formatKobo, parseNairaToKobo } from "@/lib/money";

export type ComponentKind = "allowance" | "deduction";
export type PayComponent = { id: string; name: string; kind: ComponentKind; calc: "fixed" | "percent"; default_kobo: number; default_bps: number; sort: number; active: boolean };
export type PaySettings = {
  pension_on: boolean; pension_employee_bps: number; pension_employer_bps: number; payslip_note: string | null;
  expense_categories: string[]; accountant_limit_kobo: number | null; admins_see_pay: boolean;
};
export type LineItem = { name: string; kind: ComponentKind; kobo: number };
export type Adjustment = { label: string; kind: "bonus" | "deduction"; kobo: number };
export type Attendance = { school_days: number; present: number; late: number; absent: number };
export type RunStatus = "draft" | "submitted" | "approved" | "paid" | "cancelled";
export type ExpenseStatus = "pending" | "approved" | "rejected" | "paid" | "cancelled";

export const DEFAULT_SETTINGS: PaySettings = {
  pension_on: false, pension_employee_bps: 800, pension_employer_bps: 1000, payslip_note: null,
  expense_categories: ["Stationery", "Repairs and maintenance", "Fuel and transport", "Utilities", "Food and kitchen", "Cleaning", "Events", "Other"],
  accountant_limit_kobo: null, admins_see_pay: false,
};
export const PENSION_LABEL = "Pension (employee)";
export const MAX_ADJUSTMENTS = 10;
export const PAYSLIP_LINK_DAYS = 30;

export const RUN_STATUS_LABEL: Record<RunStatus, string> = { draft: "Being prepared", submitted: "Waiting for approval", approved: "Approved", paid: "Paid", cancelled: "Cancelled" };
export const RUN_TONE: Record<RunStatus, string> = {
  draft: "bg-muted text-ink", submitted: "bg-amber-100 text-amber-900", approved: "bg-sky-100 text-sky-900", paid: "bg-emerald-100 text-emerald-900", cancelled: "bg-muted text-muted-foreground",
};
export const EXPENSE_STATUS_LABEL: Record<ExpenseStatus, string> = { pending: "Waiting", approved: "Approved, not paid", rejected: "Rejected", paid: "Paid", cancelled: "Withdrawn" };
export const EXPENSE_TONE: Record<ExpenseStatus, string> = {
  pending: "bg-amber-100 text-amber-900", approved: "bg-sky-100 text-sky-900", rejected: "bg-red-100 text-red-900", paid: "bg-emerald-100 text-emerald-900", cancelled: "bg-muted text-muted-foreground",
};

const pct = (base: number, bps: number) => Math.round((base * bps) / 10000);

/** Pension in Nigeria is worked out on basic, housing and transport. */
export const pensionable = (name: string) => /hous|transport/i.test(name);

/** What one staff member's amount for a component is: their own figure if set, otherwise the school's default. */
export function componentAmount(c: Pick<PayComponent, "calc" | "default_kobo" | "default_bps">, basicKobo: number, own: number | undefined): number {
  if (c.calc === "fixed") return Math.max(0, Math.round(own ?? c.default_kobo));
  return pct(basicKobo, Math.max(0, Math.min(10000, Math.round(own ?? c.default_bps))));
}

export type Worked = { items: LineItem[]; gross: number; deductions: number; net: number; employerPension: number };

/** One month's pay for one person: basic plus allowances, less deductions, pension and one-off changes. */
export function workOutPay(o: {
  basicKobo: number; components: PayComponent[]; own: Record<string, number>; settings: Pick<PaySettings, "pension_on" | "pension_employee_bps" | "pension_employer_bps">; adjustments?: Adjustment[];
}): Worked {
  const items: LineItem[] = [];
  let pensionBase = o.basicKobo;
  for (const c of [...o.components].filter((c) => c.active).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name))) {
    const kobo = componentAmount(c, o.basicKobo, o.own[c.id]);
    if (!kobo) continue;
    items.push({ name: c.name, kind: c.kind, kobo });
    if (c.kind === "allowance" && pensionable(c.name)) pensionBase += kobo;
  }
  let employerPension = 0;
  if (o.settings.pension_on) {
    const own = pct(pensionBase, o.settings.pension_employee_bps);
    if (own) items.push({ name: PENSION_LABEL, kind: "deduction", kobo: own });
    employerPension = pct(pensionBase, o.settings.pension_employer_bps);
  }
  const adj = o.adjustments ?? [];
  const gross = o.basicKobo + sum(items.filter((i) => i.kind === "allowance")) + adj.filter((a) => a.kind === "bonus").reduce((s, a) => s + a.kobo, 0);
  const deductions = sum(items.filter((i) => i.kind === "deduction")) + adj.filter((a) => a.kind === "deduction").reduce((s, a) => s + a.kobo, 0);
  return { items, gross, deductions, net: gross - deductions, employerPension };
}
const sum = (xs: { kobo: number }[]) => xs.reduce((s, x) => s + x.kobo, 0);

// ------------------------------------------------------------------ months

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
/** "2027-01" → "2027-01-01" (the run's month), or null. */
export function monthStart(ym: string): string | null {
  const m = MONTH_RE.exec(ym);
  return m ? `${m[1]}-${m[2]}-01` : null;
}
export function monthEnd(start: string): string {
  const [y, m] = start.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
export const monthLabel = (start: string) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${start.slice(0, 7)}-01T12:00:00Z`));
/** The months a run can be started for: last month, this month and next month. */
export function runMonths(today: string): string[] {
  const [y, m] = today.split("-").map(Number);
  return [-1, 0, 1].map((d) => new Date(Date.UTC(y, m - 1 + d, 1)).toISOString().slice(0, 10));
}

// ------------------------------------------------------------------ forms

const naira = (max = 100_000_000_00) => z.string().trim().transform((v, ctx) => {
  if (v === "" || v === "0") return 0;
  const k = parseNairaToKobo(v);
  if (k == null || k > max) { ctx.addIssue({ code: "custom", message: "Enter an amount in naira." }); return z.NEVER; }
  return k;
});
const percentBps = z.string().trim().transform((v, ctx) => {
  if (v === "") return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100 || Math.round(n * 100) !== n * 100) { ctx.addIssue({ code: "custom", message: "Enter a percentage from 0 to 100." }); return z.NEVER; }
  return Math.round(n * 100);
});
export const nairaField = naira;
export const percentField = percentBps;

export const componentSchema = z.object({
  name: z.string().trim().min(2, "Give it a name.").max(40, "Keep the name short."),
  kind: z.enum(["allowance", "deduction"]),
  calc: z.enum(["fixed", "percent"]),
  amount: z.string().trim(),
}).transform((v, ctx) => {
  const parsed = v.calc === "fixed" ? naira(10_000_000_000).safeParse(v.amount) : percentBps.safeParse(v.amount);
  if (!parsed.success) { ctx.addIssue({ code: "custom", path: ["amount"], message: parsed.error.issues[0]?.message ?? "Check the amount." }); return z.NEVER; }
  return { name: v.name, kind: v.kind, calc: v.calc, default_kobo: v.calc === "fixed" ? parsed.data : 0, default_bps: v.calc === "percent" ? parsed.data : 0 };
});

export const adjustmentSchema = z.object({
  label: z.string().trim().min(2, "Say what it's for.").max(60, "Keep it short."),
  kind: z.enum(["bonus", "deduction"]),
  amount: naira(1_000_000_000_0),
}).refine((v) => v.amount > 0, { path: ["amount"], message: "Enter an amount." });

export const categorySchema = z.array(z.string().trim().min(2).max(40)).min(1, "Keep at least one category.").max(30, "That's too many categories.")
  .refine((c) => new Set(c.map((x) => x.toLowerCase())).size === c.length, "Each category once.");

export const expenseSchema = z.object({
  spent_on: z.iso.date("Pick the date."),
  category: z.string().trim().min(2).max(40),
  amount: naira(),
  description: z.string().trim().min(3, "Say what it was for.").max(500, "Keep it under 500 characters."),
}).refine((v) => v.amount > 0, { path: ["amount"], message: "Enter the amount." });

export const RECEIPT_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
export function receiptExt(type: string): string | null {
  return type === "image/jpeg" ? "jpg" : type === "image/png" ? "png" : type === "image/webp" ? "webp" : type === "application/pdf" ? "pdf" : null;
}
/** The first bytes of a receipt must match what it says it is. */
export function receiptLooksRight(type: string, head: Uint8Array): boolean {
  const b = (...xs: number[]) => xs.every((x, i) => head[i] === x);
  if (type === "image/jpeg") return b(0xff, 0xd8, 0xff);
  if (type === "image/png") return b(0x89, 0x50, 0x4e, 0x47);
  if (type === "image/webp") return b(0x52, 0x49, 0x46, 0x46) && head[8] === 0x57 && head[9] === 0x45;
  if (type === "application/pdf") return b(0x25, 0x50, 0x44, 0x46);
  return false;
}

// ------------------------------------------------------------------ words

/** The WhatsApp to a staff member when payslips are sent. No amounts beyond their own net pay. */
export function payslipText(o: { name: string; month: string; net: number; school: string; url: string }): string {
  return `Hello ${o.name}, your payslip for ${o.month} from ${o.school} is ready. Net pay: ${formatKobo(o.net)}. View it here (private to you, works for ${PAYSLIP_LINK_DAYS} days): ${o.url}`;
}
/** The WhatsApp to the Director when a payroll is waiting. */
export function approvalText(o: { month: string; staff: number; net: number; school: string; url: string }): string {
  return `${o.school}: the payroll for ${o.month} (${o.staff} staff, ${formatKobo(o.net)} net) is waiting for your approval. ${o.url}`;
}

/** The narration on the bank file: short, the school and the month, letters and spaces only. */
export function narration(school: string, month: string): string {
  return `${school} salary ${monthLabel(month)}`.replace(/[^A-Za-z0-9 ]/g, "").replace(/\s+/g, " ").slice(0, 30).trim();
}

export const BANK_HEADERS = ["Account name", "Account number", "Bank", "Bank code", "Amount (NGN)", "Narration", "Staff"];
export function bankRow(o: { accountName: string; accountNumber: string; bank: string; bankCode: string; netKobo: number; narration: string; staff: string }): (string | number)[] {
  return [o.accountName, o.accountNumber, o.bank, o.bankCode, o.netKobo / 100, o.narration, o.staff];
}

/** Monthly totals per component across a run's lines. */
export function componentTotals(lines: { basic_kobo: number; items: LineItem[]; adjustments: Adjustment[] }[]): { name: string; kind: ComponentKind | "basic"; kobo: number }[] {
  const map = new Map<string, { name: string; kind: ComponentKind | "basic"; kobo: number }>();
  const add = (name: string, kind: ComponentKind | "basic", kobo: number) => {
    const k = `${kind}:${name}`;
    const cur = map.get(k) ?? { name, kind, kobo: 0 };
    cur.kobo += kobo;
    map.set(k, cur);
  };
  for (const l of lines) {
    add("Basic", "basic", l.basic_kobo);
    for (const i of l.items) add(i.name, i.kind, i.kobo);
    for (const a of l.adjustments) add(a.kind === "bonus" ? "One-off additions" : "One-off deductions", a.kind === "bonus" ? "allowance" : "deduction", a.kobo);
  }
  const order = { basic: 0, allowance: 1, deduction: 2 } as const;
  return [...map.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
}

/** Expense totals per category, biggest first. */
export function categoryTotals(rows: { category: string; amount_kobo: number }[]): { category: string; kobo: number; count: number }[] {
  const m = new Map<string, { category: string; kobo: number; count: number }>();
  for (const r of rows) {
    const c = m.get(r.category) ?? { category: r.category, kobo: 0, count: 0 };
    c.kobo += r.amount_kobo; c.count += 1;
    m.set(r.category, c);
  }
  return [...m.values()].sort((a, b) => b.kobo - a.kobo || a.category.localeCompare(b.category));
}

/** Who may approve an expense: the Director always, the Accountant up to the school's limit (if one is set). */
export function canDecideExpense(role: string, amountKobo: number, limitKobo: number | null): boolean {
  if (role === "director") return true;
  return role === "accountant" && limitKobo != null && amountKobo <= limitKobo;
}

/** Pay may be seen by the Director and the Accountant, and by school admins only if the Director allows it. */
export function seesPay(role: string, adminsSeePay: boolean): boolean {
  return role === "director" || role === "accountant" || (role === "school_admin" && adminsSeePay);
}

export const nairaInput = (kobo: number | null | undefined) => (kobo ? (kobo / 100).toFixed(kobo % 100 ? 2 : 0) : "");
export const percentInput = (bps: number | null | undefined) => (bps ? String(bps / 100) : "");
