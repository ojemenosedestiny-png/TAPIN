/**
 * The wallet ledger, server side only. Every movement of money goes through the database
 * function ledger_post (or complete / fail / reverse), which locks the wallets involved and
 * refuses a reference it has seen before. Nothing here is ever imported by browser code.
 * Amounts are whole kobo (integers) everywhere; naira only appear when formatting for people.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { assertKobo, type LedgerLine } from "@/lib/money";

export { assertKobo, formatKobo, parseNairaToKobo, transfer } from "@/lib/money";

export type WalletKind = "student" | "vendor" | "clearing" | "tapin_fees" | "school_commission" | "school_fees";
export type LedgerKind = "topup" | "purchase" | "refund" | "payout" | "fee" | "commission" | "adjustment" | "reversal" | "fee_payment" | "admission_fee";
export type { LedgerLine } from "@/lib/money";
export type DeclineReason = "insufficient_funds" | "wallet_frozen" | "wallet_closed" | "wallet_not_found";
export type PostResult =
  | { ok: true; transaction_id: string; status: "completed" | "pending" | "failed" | "reversed"; duplicate: boolean }
  | { ok: false; reason: DeclineReason | "not_found" | "not_pending" | "not_completed" | "already_reversed"; available_kobo?: number };

function rpcError(fn: string, message: string): Error {
  return new Error(`${fn} failed: ${message}`);
}

export async function ensureWallet(
  school: string, kind: WalletKind, ids: { studentId?: string; vendorId?: string } = {},
  db: SupabaseClient = createAdminClient(),
): Promise<string> {
  const { data, error } = await db.rpc("ensure_wallet", {
    p_school: school, p_kind: kind, p_student: ids.studentId ?? null, p_vendor: ids.vendorId ?? null,
  });
  if (error) throw rpcError("ensure_wallet", error.message);
  return data as string;
}

export async function post(
  args: {
    school: string; reference: string; kind: LedgerKind; lines: LedgerLine[];
    status?: "completed" | "pending"; description?: string; meta?: Record<string, unknown>; actor?: string | null;
  },
  db: SupabaseClient = createAdminClient(),
): Promise<PostResult> {
  for (const l of args.lines) assertKobo(l.amount_kobo);
  const { data, error } = await db.rpc("ledger_post", {
    p_school: args.school, p_reference: args.reference, p_kind: args.kind, p_lines: args.lines,
    p_status: args.status ?? "completed", p_description: args.description ?? null,
    p_meta: args.meta ?? {}, p_actor: args.actor ?? null,
  });
  if (error) throw rpcError("ledger_post", error.message);
  return data as PostResult;
}

export async function complete(transactionId: string, db: SupabaseClient = createAdminClient()): Promise<PostResult> {
  const { data, error } = await db.rpc("ledger_complete", { p_transaction: transactionId });
  if (error) throw rpcError("ledger_complete", error.message);
  return data as PostResult;
}

export async function fail(transactionId: string, reason: string, db: SupabaseClient = createAdminClient()): Promise<PostResult> {
  const { data, error } = await db.rpc("ledger_fail", { p_transaction: transactionId, p_reason: reason });
  if (error) throw rpcError("ledger_fail", error.message);
  return data as PostResult;
}

export async function reverse(
  transactionId: string, reference: string, opts: { description?: string; actor?: string | null } = {},
  db: SupabaseClient = createAdminClient(),
): Promise<PostResult> {
  const { data, error } = await db.rpc("ledger_reverse", {
    p_transaction: transactionId, p_reference: reference, p_description: opts.description ?? null, p_actor: opts.actor ?? null,
  });
  if (error) throw rpcError("ledger_reverse", error.message);
  return data as PostResult;
}

/** What the wallet can spend right now (balance minus money held for pending payouts). */
export async function available(walletId: string, db: SupabaseClient = createAdminClient()): Promise<number> {
  const { data, error } = await db.rpc("wallet_available", { p_wallet: walletId });
  if (error) throw rpcError("wallet_available", error.message);
  return Number(data ?? 0);
}

export type LedgerAudit = { ledger_sum_kobo: number; unbalanced: number; wallet_mismatches: number; wallets: number };

/** Recompute the books from the entries. All three numbers must be 0 for healthy books. */
export async function audit(school: string | null = null, db: SupabaseClient = createAdminClient()): Promise<LedgerAudit> {
  const { data, error } = await db.rpc("ledger_audit", { p_school: school });
  if (error) throw rpcError("ledger_audit", error.message);
  const a = data as Record<string, number | string>;
  return {
    ledger_sum_kobo: Number(a.ledger_sum_kobo), unbalanced: Number(a.unbalanced),
    wallet_mismatches: Number(a.wallet_mismatches), wallets: Number(a.wallets),
  };
}
