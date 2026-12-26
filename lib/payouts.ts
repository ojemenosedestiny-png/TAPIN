/**
 * Payouts, withdrawals and refunds: pure helpers (messages, timing, statements), unit tested.
 * lib/payouts-server.ts does the work; the money moves only in the database functions payout_settle_vendor,
 * payout_withdraw, payout_decide and pos_refund.
 */
import { formatKobo } from "@/lib/money";

export type PayoutStatus = "pending_approval" | "approved" | "paid" | "failed" | "cancelled";
export type PayoutKind = "vendor_settlement" | "withdrawal";

export const PAYOUT_STATUS_LABEL: Record<PayoutStatus, string> = {
  pending_approval: "Waiting for school approval",
  approved: "Approved, TapIn is paying",
  paid: "Paid",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Why a payout or withdrawal couldn't be started, in words a parent or admin understands. */
export function payoutProblem(reason: string | null | undefined, who = "the child"): string {
  switch (reason) {
    case "no_bank_account": return "Add a bank account first.";
    case "already_open": return "There's already a payout waiting. It needs to be paid or cancelled first.";
    case "nothing_to_pay": return "There's no money to pay out.";
    case "too_small": return "The amount is too small to pay out after fees.";
    case "insufficient_funds": return `That's more than ${who} has available.`;
    case "wallet_frozen": return `${who === "the child" ? "The card" : `${who}'s card`} is frozen. Unfreeze it first (reply FOUND), then withdraw.`;
    case "wallet_closed": return "This wallet is closed.";
    case "not_parent": return "Only the child's parent can withdraw.";
    case "bad_amount": return "Enter an amount in naira.";
    default: return "Couldn't start the payout. Please try again.";
  }
}

/** Why a refund was refused. */
export function refundProblem(reason: string | null | undefined, windowMinutes?: number): string {
  switch (reason) {
    case "window_passed": return `Refunds at the till are only allowed within ${windowMinutes ?? 60} minutes of the sale. Ask the school office.`;
    case "not_this_shop": return "This sale wasn't made at this shop.";
    case "not_refundable": return "Only paid sales can be refunded.";
    case "insufficient_funds": return "The shop's money is being paid out right now. Ask the school office to refund it.";
    case "wallet_closed": return "The child's wallet is closed. Ask the school office.";
    case "not_found": return "Sale not found.";
    default: return "Couldn't refund the sale. Please try again.";
  }
}

/** To the parent, when their withdrawal has been sent ({{1}} child, {{2}} amount, {{3}} last 4 digits). */
export function withdrawalPaidText(o: { child: string; amountKobo: number; last4: string }): string {
  return `${formatKobo(o.amountKobo)} from ${o.child}'s TapIn wallet has been paid to your bank account ****${o.last4}.`;
}

/** To the parent, when a purchase is refunded ({{1}} child, {{2}} amount, {{3}} shop, {{4}} new balance). */
export function refundText(o: { child: string; amountKobo: number; vendor: string; balanceKobo: number }): string {
  return `${o.child}'s ${formatKobo(o.amountKobo)} purchase at ${o.vendor} was refunded to their wallet. Wallet balance: ${formatKobo(o.balanceKobo)}.`;
}

/** End of term, or the child has left ({{1}} child, {{2}} balance, {{3}} school). */
export function walletNoticeText(o: { child: string; balanceKobo: number; school: string }): string {
  return `${o.child}'s TapIn wallet at ${o.school} has ${formatKobo(o.balanceKobo)}. It carries over to next term, or reply WITHDRAW to have it paid to your bank account.`;
}

/** To the vendor, when their settlement has been sent ({{1}} shop, {{2}} amount, {{3}} last 4 digits). */
export function vendorPaidText(o: { vendor: string; amountKobo: number; last4: string }): string {
  return `TapIn has paid ${formatKobo(o.amountKobo)} to your bank account ****${o.last4} for sales at ${o.vendor}.`;
}

/** WhatsApp: how much to withdraw. */
export function withdrawAmountQuestion(first: string, availableKobo: number): string {
  return `${first} has ${formatKobo(availableKobo)} available. How much should we pay to your bank account? Reply an amount (e.g. 2000) or ALL.`;
}

/** WhatsApp: the last check before a withdrawal is requested. */
export function withdrawConfirmText(o: { first: string; amountKobo: number | null; availableKobo: number; feeKobo: number; bank: string; last4: string; accountName: string }): string {
  const amount = o.amountKobo ?? o.availableKobo;
  const fee = o.feeKobo > 0 ? ` A fee of ${formatKobo(o.feeKobo)} applies, so ${formatKobo(Math.max(amount - o.feeKobo, 0))} will arrive.` : "";
  return `Withdraw ${formatKobo(amount)} from ${o.first}'s wallet to ${o.bank} ****${o.last4} (${o.accountName})?${fee} Reply YES to confirm.`;
}

/** WhatsApp: after the request is made. */
export function withdrawRequestedText(o: { first: string; netKobo: number; bank: string; last4: string }): string {
  return `Done. ${formatKobo(o.netKobo)} from ${o.first}'s wallet will be paid to ${o.bank} ****${o.last4} once the school approves it, usually within 2 working days. We'll message you when it's sent.`;
}

/** "all" (or "everything") means the whole available balance. */
export function isAll(text: string): boolean {
  return /^\s*(all|everything|all of it|the whole (balance|amount))\s*[.!]?\s*$/i.test(text);
}

export function isYes(text: string): boolean {
  return /^\s*(yes|y|yeah|yep|ok|okay|confirm|go ahead)\s*[.!]?\s*$/i.test(text);
}

/**
 * Whether a vendor's settlement is due today. Daily: every weekday (Mon-Fri). Weekly: on the school's
 * settlement day (0 Sunday ... 6 Saturday).
 */
export function settlementDue(schedule: "daily" | "weekly", settlementWeekday: number, todayWeekday: number): boolean {
  if (schedule === "daily") return todayWeekday >= 1 && todayWeekday <= 5;
  return todayWeekday === settlementWeekday;
}

/** Day of the week (0 Sunday) for a YYYY-MM-DD date. */
export function weekdayOf(isoDate: string): number {
  return new Date(`${isoDate}T12:00:00Z`).getUTCDay();
}

const csvCell = (v: string | number) => {
  const s = String(v);
  // Quotes doubled; a leading = + - @ is neutralised so a spreadsheet won't treat the cell as a formula
  // (plain numbers like -300.00 are left as they are).
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export type StatementRow = { at: string; kind: "sale" | "refund" | "payout"; detail: string; amountKobo: number };

/** A vendor's statement: sales in, refunds out, payouts out, with a running total. Naira with 2 decimals. */
export function statementCsv(vendor: string, from: string, to: string, rows: StatementRow[]): string {
  const naira = (k: number) => (k / 100).toFixed(2);
  const out = [[`Statement for ${vendor}`, `${from} to ${to}`].map(csvCell).join(","), ["Date and time", "Type", "Details", "Amount (NGN)", "Running total (NGN)"].map(csvCell).join(",")];
  let running = 0;
  for (const r of [...rows].sort((a, b) => a.at.localeCompare(b.at))) {
    running += r.amountKobo;
    out.push([r.at, r.kind, r.detail, naira(r.amountKobo), naira(running)].map(csvCell).join(","));
  }
  const sum = (k: StatementRow["kind"]) => rows.filter((r) => r.kind === k).reduce((n, r) => n + r.amountKobo, 0);
  out.push("", ["Sales", naira(sum("sale"))].map(csvCell).join(","), ["Refunds", naira(sum("refund"))].map(csvCell).join(","), ["Paid out", naira(sum("payout"))].map(csvCell).join(","));
  return `${out.join("\n")}\n`;
}

/** Reconciliation result in one line, for TapIn's alert. */
export function reconcileText(o: { status: "ok" | "mismatch" | "no_balance" | "books_broken"; ledgerPoolKobo: number; opayBalanceKobo: number | null; differenceKobo: number | null }): string {
  switch (o.status) {
    case "ok": return `TapIn wallet check: OK. Ledger ${formatKobo(o.ledgerPoolKobo)} matches the Flutterwave balance.`;
    case "mismatch": return `TapIn wallet check: MISMATCH. Ledger says ${formatKobo(o.ledgerPoolKobo)}, Flutterwave has ${formatKobo(o.opayBalanceKobo ?? 0)} (difference ${formatKobo(o.differenceKobo ?? 0)}). Check Platform → Payouts.`;
    case "books_broken": return "TapIn wallet check: THE LEDGER DOESN'T BALANCE. Stop payouts and check Platform → Payouts now.";
    case "no_balance": return `TapIn wallet check: no Flutterwave balance entered in the last 24 hours. Ledger says ${formatKobo(o.ledgerPoolKobo)} should be in the pool. Enter today's balance on Platform → Payouts.`;
  }
}
