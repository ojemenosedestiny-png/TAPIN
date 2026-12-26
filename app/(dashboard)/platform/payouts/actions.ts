"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { decryptAccount } from "@/lib/bank";
import { parseNairaToKobo } from "@/lib/money";
import { decidePayout, reconcile } from "@/lib/payouts-server";
import { processOutbox } from "@/lib/alerts";
import { fieldErrors, idSchema } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";

/** TapIn marks an approved payout as sent (with the bank transfer reference) or failed. */
export async function markPayout(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(fd.get("payout_id"));
  const action = fd.get("action") === "paid" ? "paid" : fd.get("action") === "failed" ? "failed" : null;
  if (!id.success || !action) return { errors: { _form: "Invalid payout." } };
  const reference = String(fd.get("reference") ?? "").trim();
  const note = String(fd.get("note") ?? "").trim().slice(0, 300) || null;
  if (action === "paid" && !/^[A-Za-z0-9_\-/.:]{3,100}$/.test(reference)) return { errors: { reference: "Enter the transfer reference from the bank or Flutterwave." } };
  if (action === "failed" && !note) return { errors: { note: "Say why it failed (the school and parent will see it)." } };
  const db = createAdminClient();
  const r = await decidePayout(db, id.data, action, actor.id, action === "paid" ? reference : null, note);
  if (!r.ok) return { errors: { _form: r.reason === "not_approved" ? "Only approved payouts can be marked." : r.reason === "reference_required" ? "Enter the transfer reference." : "Could not update the payout." } };
  await writeAudit({ schoolId: String(r.school_id ?? ""), actorId: actor.id, action: `payout.${action}`, entity: "payouts", entityId: id.data, details: { reference: action === "paid" ? reference : undefined, note } });
  if (action === "paid") await processOutbox(db, { schoolId: String(r.school_id), limit: 10 }).catch(() => {});
  revalidatePath("/platform/payouts");
  return { ok: action === "paid" ? "Marked paid. The recipient has been told." : "Marked failed. The money is back in the wallet." };
}

/** Shows one payout's full account number to TapIn, to send the transfer. Every reveal is audited. */
export async function revealAccount(payoutId: string): Promise<{ number?: string; error?: string }> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(payoutId);
  if (!id.success) return { error: "Invalid payout." };
  const db = createAdminClient();
  const { data: p } = await db.from("payouts").select("id, school_id, status, bank_accounts(account_number_enc)").eq("id", id.data).single();
  const enc = (p?.bank_accounts as unknown as { account_number_enc: string } | null)?.account_number_enc;
  if (!p || !enc) return { error: "Not found." };
  if (p.status !== "approved") return { error: "Only approved payouts can be paid." };
  try {
    const number = decryptAccount(enc);
    await writeAudit({ schoolId: p.school_id as string, actorId: actor.id, action: "payout.reveal_account", entity: "payouts", entityId: p.id as string, details: {} });
    return { number };
  } catch {
    return { error: "Couldn't read the account number. Check BANK_DATA_KEY." };
  }
}

/** TapIn types in the pooled balance (Flutterwave); the ledger is checked against it at once. */
export async function recordOpayBalance(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const actor = await requireArea("platform");
  const raw = String(fd.get("balance") ?? "").trim();
  const kobo = /^0+(\.0+)?$/.test(raw) ? 0 : parseNairaToKobo(raw);
  if (kobo === null) return { errors: { balance: "Enter the Flutterwave balance in naira, e.g. 1250000.50" } };
  const note = String(fd.get("note") ?? "").trim().slice(0, 300) || null;
  const r = await reconcile(createAdminClient(), { source: "manual", opayBalanceKobo: kobo, enteredBy: actor.id, note });
  revalidatePath("/platform/payouts");
  if (r.status === "ok") return { ok: "Matches the ledger." };
  return { errors: { _form: r.status === "books_broken" ? "The ledger doesn't balance. Stop payouts and investigate." : "Doesn't match the ledger. See the difference below." } };
}

const feesSchema = z.object({
  school_id: idSchema,
  tapin_fee_percent: z.coerce.number({ message: "Enter a percentage." }).min(0).max(10, "At most 10%."),
  withdrawal_fee: z.coerce.number({ message: "Enter an amount in naira." }).int("Whole naira.").min(0).max(1000, "At most ₦1,000."),
  fees_percent: z.coerce.number({ message: "Enter a percentage." }).min(0).max(10, "At most 10%."),
});

/** TapIn's fees for one school: a percentage of vendor settlements, a flat fee per parent withdrawal, and a percentage of school-fee payouts. */
export async function saveWalletFees(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const actor = await requireArea("platform");
  const parsed = feesSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const bps = Math.round(parsed.data.tapin_fee_percent * 100);
  const feesBps = Math.round(parsed.data.fees_percent * 100);
  const db = createAdminClient();
  const { error } = await db.from("wallet_settings").upsert(
    { school_id: parsed.data.school_id, tapin_fee_bps: bps, withdrawal_fee_kobo: parsed.data.withdrawal_fee * 100, fees_tapin_bps: feesBps, updated_at: new Date().toISOString() },
    { onConflict: "school_id" },
  );
  if (error) return { errors: { _form: "Could not save the fees." } };
  await writeAudit({ schoolId: parsed.data.school_id, actorId: actor.id, action: "wallet_fees.update", entity: "wallet_settings", entityId: parsed.data.school_id, details: { tapin_fee_bps: bps, withdrawal_fee_kobo: parsed.data.withdrawal_fee * 100, fees_tapin_bps: feesBps } });
  revalidatePath("/platform/payouts");
  return { ok: "Fees saved." };
}
