/**
 * Wallet top-ups: pure helpers, unit tested. lib/topups-server.ts does the work.
 * Amounts are whole kobo; naira only appear in messages.
 */
import { randomBytes } from "node:crypto";
import { formatKobo, parseNairaToKobo } from "@/lib/money";

export const TOPUP_REF = /^TAPIN-TOP-[0-9A-F]{12}$/;
export const DEFAULT_MIN_TOPUP_KOBO = 50_000; // ₦500
export const DEFAULT_MAX_TOPUP_KOBO = 5_000_000; // ₦50,000
/** Pending top-ups are checked with Flutterwave until this old, then marked expired (the checkout lasts 30 minutes). */
export const TOPUP_EXPIRE_MS = 6 * 60 * 60_000;

export type TopupLimits = { minKobo: number; maxKobo: number };

/** TAPIN-TOP-1A2B3C4D5E6F */
export function newTopupReference(): string {
  return `TAPIN-TOP-${randomBytes(6).toString("hex").toUpperCase()}`;
}

/** The ledger reference for a top-up: one per online payment, so a payment can only ever credit once. */
export function topupLedgerReference(reference: string): string {
  return `topup:${reference}`;
}

/**
 * An amount in a parent's message: "5000", "5,000", "₦2,500", "N3000", "5k", "top up Ada 2000 naira".
 * Kobo, or null when there's no amount (or more than one, so we don't guess).
 */
export function parseTopupAmount(text: string): number | null {
  const found = [...text.toLowerCase().replace(/[’‘]/g, "'").matchAll(/(?:₦|\bn(?:gn)?\s?)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(k\b)?/g)];
  if (found.length !== 1) return null;
  const [, whole, frac, k] = found[0]!;
  if (k) {
    if (frac) return null;
    const n = Number(whole!.replace(/,/g, ""));
    return Number.isSafeInteger(n * 100_000) && n > 0 ? n * 100_000 : null;
  }
  return parseNairaToKobo(`${whole}${frac ? `.${frac}` : ""}`);
}

/** Null when the amount is allowed, otherwise what to tell the parent. */
export function topupAmountProblem(kobo: number, limits: TopupLimits): string | null {
  if (kobo < limits.minKobo) return `The smallest top-up is ${formatKobo(limits.minKobo)}.`;
  if (kobo > limits.maxKobo) return `The largest single top-up is ${formatKobo(limits.maxKobo)}.`;
  return null;
}

export function howMuchQuestion(first: string, limits: TopupLimits): string {
  return `How much would you like to add to ${first}'s wallet? Reply with the amount, e.g. 2000 (from ${formatKobo(limits.minKobo)} to ${formatKobo(limits.maxKobo)}).`;
}

export function topupLinkText(o: { first: string; amountKobo: number; url: string; feeKobo?: number }): string {
  const fee = o.feeKobo ?? 0;
  return [
    `Here's your link to add ${formatKobo(o.amountKobo)} to ${o.first}'s wallet:`,
    o.url,
    ...(fee > 0 ? ["", `You'll pay ${formatKobo(o.amountKobo + fee)} (${formatKobo(o.amountKobo)} + ${formatKobo(fee)} payment fee). ${o.first} gets the full ${formatKobo(o.amountKobo)}.`] : []),
    "",
    "Pay by card, bank transfer or USSD on the Flutterwave page. The link works for 30 minutes.",
    "I'll send a receipt here as soon as the money arrives.",
  ].join("\n");
}

/** The WhatsApp receipt ({{1}} child, {{2}} amount, {{3}} new balance, {{4}} school) and its SMS/text form. */
export function receiptText(o: { child: string; amountKobo: number; balanceKobo: number; school: string }): string {
  return `${formatKobo(o.amountKobo)} has been added to ${o.child}'s TapIn wallet at ${o.school}. New balance: ${formatKobo(o.balanceKobo)}.`;
}

export function balanceLine(first: string, balanceKobo: number | null, frozen = false): string {
  return `${first}: ${formatKobo(balanceKobo ?? 0)}${frozen ? " (card frozen)" : ""}`;
}

/** "Which child?" for something that's for one child only (no "All of them"). */
export function whichOneChildQuestion(kids: { first: string }[], what: string): string {
  return [`Which child ${what}? Reply with a number:`, ...kids.map((k, i) => `${i + 1} ${k.first}`)].join("\n");
}
