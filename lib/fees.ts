/**
 * School fees online (9b): pure helpers, unit tested. lib/fees-server.ts does the work.
 * Amounts are whole kobo; naira only appear in messages.
 */
import { randomBytes } from "node:crypto";
import { formatKobo } from "@/lib/money";
import { SITE_URL } from "@/lib/site";

export const FEE_PAY_REF = /^TAPIN-FEE-[0-9A-F]{12}$/;
export const BILL_CODE = /^[0-9a-f]{16}$/;
/** The smallest online part payment (unless less than that is owed). */
export const FEE_MIN_PAYMENT_KOBO = 100_000; // ₦1,000
/** Pending online payments are checked with Flutterwave until this old, then marked expired (the checkout lasts 30 minutes). */
export const FEE_PAYMENT_EXPIRE_MS = 6 * 60 * 60_000;

/** TAPIN-FEE-1A2B3C4D5E6F */
export function newFeePaymentReference(): string {
  return `TAPIN-FEE-${randomBytes(6).toString("hex").toUpperCase()}`;
}

/** The ledger reference for an online fee payment: one per online payment, so it can only ever count once. */
export function feeLedgerReference(reference: string): string {
  return `fee:${reference}`;
}

/** The parent's pay link for a bill. */
export function payUrl(code: string, base = SITE_URL): string {
  return `${base}/pay/${code}`;
}

export function owingKobo(bill: { total_kobo: number | string; paid_kobo: number | string }): number {
  return Math.max(Number(bill.total_kobo) - Number(bill.paid_kobo), 0);
}

/** Null when the parent may pay this amount now, otherwise what to tell them. Any amount, up to what's owed. */
export function feeAmountProblem(kobo: number, owing: number): string | null {
  if (owing <= 0) return "Nothing is owed on this bill.";
  if (!Number.isSafeInteger(kobo) || kobo <= 0) return "Enter the amount you'd like to pay.";
  if (kobo > owing) return `The most you can pay is ${formatKobo(owing)}, what's still owed.`;
  const min = Math.min(FEE_MIN_PAYMENT_KOBO, owing);
  if (kobo < min) return `The smallest payment is ${formatKobo(min)}.`;
  return null;
}

/** "15 January 2027" */
export function dueDateText(isoDate: string): string {
  return new Date(`${isoDate}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** Whole days from today to the due date (negative once it's passed). Both ISO dates. */
export function daysUntil(dueOn: string, today: string): number {
  return Math.round((Date.parse(`${dueOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export type ReminderKind = "soon" | "due" | "overdue";
/** Reminders go 7 days before the due date, on the day, then every 7 days while anything is owed. */
export function reminderKind(dueOn: string, today: string): ReminderKind | null {
  const d = daysUntil(dueOn, today);
  if (d === 7) return "soon";
  if (d === 0) return "due";
  if (d < 0 && -d % 7 === 0) return "overdue";
  return null;
}

type BillMsg = { child: string; term: string; school: string; owingKobo: number; dueOn: string; url: string };

/** The bill on WhatsApp: {{1}} child, {{2}} term, {{3}} amount and due date, {{4}} pay link. */
export function billVars(m: BillMsg): Record<string, string> {
  return { "1": m.child, "2": m.term, "3": `${formatKobo(m.owingKobo)} by ${dueDateText(m.dueOn)}`, "4": m.url };
}
export function billText(m: BillMsg): string {
  return `${m.school}: ${m.child}'s fees for ${m.term} are ${formatKobo(m.owingKobo)}, due by ${dueDateText(m.dueOn)}. Pay any amount online: ${m.url}`;
}

/** A reminder uses the same four values as the bill. */
export function reminderText(m: BillMsg, kind: ReminderKind): string {
  const when = kind === "soon" ? `are due on ${dueDateText(m.dueOn)}` : kind === "due" ? "are due today" : `were due on ${dueDateText(m.dueOn)}`;
  return `${m.school}: a reminder that ${m.child}'s fees for ${m.term} ${when}. Still owing: ${formatKobo(m.owingKobo)}. Pay online: ${m.url}`;
}

type ReceiptMsg = { child: string; term: string; school: string; paidKobo: number; owingKobo: number; reference: string };

/** The receipt: {{1}} child, {{2}} amount paid, {{3}} what's still owed, {{4}} school. */
export function feeReceiptVars(m: ReceiptMsg): Record<string, string> {
  return { "1": m.child, "2": formatKobo(m.paidKobo), "3": m.owingKobo > 0 ? formatKobo(m.owingKobo) : "nothing, fully paid", "4": m.school };
}
export function feeReceiptText(m: ReceiptMsg): string {
  const rest = m.owingKobo > 0 ? `Still owing: ${formatKobo(m.owingKobo)}.` : `${m.term} fees are now fully paid.`;
  return `${m.school} received ${formatKobo(m.paidKobo)} for ${m.child}'s ${m.term} fees (ref ${m.reference}). ${rest}`;
}

/** One line per bill for the WhatsApp assistant's "Fees" reply. */
export function feeStatusLine(o: { first: string; term: string; totalKobo: number; paidKobo: number; dueOn: string; url: string; cancelled?: boolean }): string {
  const owing = Math.max(o.totalKobo - o.paidKobo, 0);
  if (o.cancelled) return `${o.first} (${o.term}): this bill was cancelled. Please contact the school office.`;
  if (owing === 0) return `${o.first} (${o.term}): fully paid, ${formatKobo(o.paidKobo)}. Thank you.`;
  const paid = o.paidKobo > 0 ? ` (${formatKobo(o.paidKobo)} paid)` : "";
  return `${o.first} (${o.term}): ${formatKobo(owing)} owing${paid}, due ${dueDateText(o.dueOn)}. Pay any amount here: ${o.url}`;
}
