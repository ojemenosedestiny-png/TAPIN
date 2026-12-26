"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { feeAdjustSchema, feeDiscountSchema, feeItemSchema, feePaymentSchema, feeTermSchema, fieldErrors, idSchema } from "@/lib/validation";
import { formatKobo } from "@/lib/money";
import { sendBills } from "@/lib/fees-server";
import { z } from "zod";
import { BANKS, bankStorageReady, parseAccountNumber } from "@/lib/bank";
import { requestFeesPayout, saveBankAccount } from "@/lib/payouts-server";
import type { ActionState } from "@/components/forms/field";

/** Every fee action: a school admin of a school with fees. Writes go through the server client, scoped to the school. */
async function feeAdmin() {
  const user = await requireSchoolArea("fees");
  await requireFeature(user.schoolId, "fees");
  return { user, db: createAdminClient() };
}
const done = (msg: string): ActionState => { revalidatePath("/fees"); return { ok: msg }; };
const fail = (msg: string): ActionState => ({ errors: { _form: msg } });
/** Where the money goes, and sending it, stay with the Director and school admins (not the accountant). */
const MONEY_OUT = "Only the Director or a school admin can change the bank account or ask for a payout.";

/** A bill of this school (the id came from the browser, so it is checked). */
async function ownBill(db: ReturnType<typeof createAdminClient>, schoolId: string, billId: string) {
  const { data } = await db.from("fee_bills").select("id, student_id, status, total_kobo, paid_kobo").eq("id", billId).eq("school_id", schoolId).maybeSingle();
  return data;
}

export async function saveTerm(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const parsed = feeTermSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const id = fd.get("id");
  const row = { ...parsed.data, school_id: user.schoolId };
  const { error } = id
    ? await db.from("fee_terms").update(parsed.data).eq("id", String(id)).eq("school_id", user.schoolId)
    : await db.from("fee_terms").insert({ ...row, created_by: user.id });
  if (error) return error.code === "23505" ? { errors: { name: "There is already a term with this name." } } : fail("Could not save the term.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: id ? "fees.term_update" : "fees.term_create", entity: "fee_terms", entityId: id ? String(id) : null, details: parsed.data });
  return done(id ? "Term saved." : "Term added. Now add the fees for each class.");
}

export async function addItem(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const parsed = feeItemSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { amount, ...rest } = parsed.data;
  const { error } = await db.from("fee_items").insert({ ...rest, amount_kobo: amount, school_id: user.schoolId });
  if (error) return fail("Could not add the fee.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.item_add", entity: "fee_items", entityId: null, details: { ...rest, amount_kobo: amount } });
  return done(`${parsed.data.label} (${formatKobo(amount)}) added.`);
}

export async function removeItem(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return fail("Invalid fee.");
  const { error } = await db.from("fee_items").delete().eq("id", id.data).eq("school_id", user.schoolId);
  if (error) return fail("Could not remove the fee.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.item_remove", entity: "fee_items", entityId: id.data, details: {} });
  return done("Removed. Bills already created keep it; new bills won't have it.");
}

export async function createBills(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const id = idSchema.safeParse(fd.get("term_id"));
  if (!id.success) return fail("Invalid term.");
  const { data: term } = await db.from("fee_terms").select("id").eq("id", id.data).eq("school_id", user.schoolId).maybeSingle();
  if (!term) return fail("Term not found.");
  const { data, error } = await db.rpc("fee_issue_bills", { p_term: id.data, p_actor: user.id });
  if (error) { console.error("fee_issue_bills", error); return fail("Could not create the bills."); }
  const n = Number(data);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.bills_create", entity: "fee_terms", entityId: id.data, details: { bills: n } });
  return done(n ? `${n} bill${n === 1 ? "" : "s"} created.` : "Every child already has a bill for this term (or no fees match their class).");
}

/** Sends each unsent, unpaid bill of the term to the child's parents on WhatsApp, with its pay link. */
export async function sendTermBills(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const id = idSchema.safeParse(fd.get("term_id"));
  if (!id.success) return fail("Invalid term.");
  const { data: term } = await db.from("fee_terms").select("id").eq("id", id.data).eq("school_id", user.schoolId).maybeSingle();
  if (!term) return fail("Term not found.");
  const r = await sendBills(db, { schoolId: user.schoolId, termId: id.data });
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.bills_send", entity: "fee_terms", entityId: id.data, details: r });
  if (!r.bills) return done("Every unpaid bill has already been sent.");
  return done(`${r.bills} bill${r.bills === 1 ? "" : "s"} sent to ${r.messages} parent${r.messages === 1 ? "" : "s"}.`);
}

/** Cash, bank transfer or POS paid at the office. Never more than is outstanding. */
export async function recordPayment(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const parsed = feePaymentSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const bill = await ownBill(db, user.schoolId, parsed.data.bill_id);
  if (!bill) return fail("Bill not found.");
  if (bill.status === "cancelled") return fail("This bill was cancelled.");
  const outstanding = Number(bill.total_kobo) - Number(bill.paid_kobo);
  if (parsed.data.amount > outstanding) return { errors: { amount: `Only ${formatKobo(Math.max(outstanding, 0))} is outstanding.` } };
  const reference = `${parsed.data.method}-${randomBytes(8).toString("hex")}`;
  const { data: row, error } = await db.from("fee_payments").insert({
    school_id: user.schoolId, bill_id: bill.id, student_id: bill.student_id, method: parsed.data.method, reference,
    amount_kobo: parsed.data.amount, status: "paid", paid_at: new Date().toISOString(), note: parsed.data.note || null, recorded_by: user.id,
  }).select("id").single();
  if (error || !row) return fail("Could not record the payment.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.payment_record", entity: "fee_payments", entityId: row.id, details: { bill: bill.id, method: parsed.data.method, amount_kobo: parsed.data.amount } });
  return done(`${formatKobo(parsed.data.amount)} recorded.`);
}

/** Undo a payment recorded by mistake (office payments only; online payments are refunded, not voided). */
export async function voidPayment(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return fail("Invalid payment.");
  const { data, error } = await db.from("fee_payments").update({ status: "void", voided_at: new Date().toISOString(), voided_by: user.id })
    .eq("id", id.data).eq("school_id", user.schoolId).eq("status", "paid").neq("method", "opay").select("id, amount_kobo").maybeSingle();
  if (error || !data) return fail("This payment can't be undone.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.payment_void", entity: "fee_payments", entityId: id.data, details: { amount_kobo: data.amount_kobo } });
  return done("Payment undone.");
}

export async function adjustBill(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const parsed = feeAdjustSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const bill = await ownBill(db, user.schoolId, parsed.data.bill_id);
  if (!bill) return fail("Bill not found.");
  if (bill.status === "cancelled") return fail("This bill was cancelled.");
  const amount = parsed.data.direction === "charge" ? parsed.data.amount : -parsed.data.amount;
  if (amount < 0 && -amount > Number(bill.total_kobo)) return { errors: { amount: `The bill is only ${formatKobo(Number(bill.total_kobo))}.` } };
  const { error } = await db.from("fee_bill_lines").insert({ bill_id: bill.id, school_id: user.schoolId, kind: "adjustment", label: parsed.data.label, amount_kobo: amount, created_by: user.id });
  if (error) return fail("Could not change the bill.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.bill_adjust", entity: "fee_bills", entityId: bill.id, details: { label: parsed.data.label, amount_kobo: amount } });
  return done(amount > 0 ? `${formatKobo(amount)} added to the bill.` : `${formatKobo(-amount)} taken off the bill.`);
}

/** A child who left: their bill no longer counts. Only bills with nothing paid can be cancelled. */
export async function cancelBill(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return fail("Invalid bill.");
  const { data, error } = await db.from("fee_bills").update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", id.data).eq("school_id", user.schoolId).eq("paid_kobo", 0).neq("status", "cancelled").select("id").maybeSingle();
  if (error || !data) return fail("Only a bill with nothing paid can be cancelled. Undo its payments first.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.bill_cancel", entity: "fee_bills", entityId: id.data, details: {} });
  return done("Bill cancelled.");
}

export async function saveDiscount(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const parsed = feeDiscountSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { data: st } = await db.from("students").select("id").eq("id", parsed.data.student_id).eq("school_id", user.schoolId).maybeSingle();
  if (!st) return fail("Student not found.");
  const { error } = await db.from("fee_discounts").upsert({ ...parsed.data, school_id: user.schoolId }, { onConflict: "student_id" });
  if (error) return fail("Could not save the discount.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.discount_set", entity: "fee_discounts", entityId: null, details: parsed.data });
  return done("Discount saved. It applies to bills created from now on; use Adjust to change a bill already made.");
}

export async function removeDiscount(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  const id = idSchema.safeParse(fd.get("student_id"));
  if (!id.success) return fail("Invalid student.");
  const { error } = await db.from("fee_discounts").delete().eq("student_id", id.data).eq("school_id", user.schoolId);
  if (error) return fail("Could not remove the discount.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.discount_remove", entity: "fee_discounts", entityId: null, details: { student: id.data } });
  return done("Discount removed.");
}

const schoolBankSchema = z.object({
  bank_code: z.string().refine((c) => BANKS.some((b) => b.code === c), "Choose the bank."),
  account_number: z.string().trim().refine((v) => parseAccountNumber(v) !== null, "Enter the 10-digit account number."),
  account_name: z.string().trim().min(2, "Enter the name on the account.").max(120),
});

/** The school's own bank account, where fee payouts go. Stored encrypted; only the last 4 digits are ever shown. */
export async function saveSchoolBank(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  if (!isAdminRole(user.role)) return fail(MONEY_OUT);
  if (!bankStorageReady()) return fail("Bank accounts can't be saved yet. TapIn needs to finish setting up payouts.");
  const parsed = schoolBankSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const bank = BANKS.find((b) => b.code === parsed.data.bank_code)!;
  const r = await saveBankAccount(db, {
    schoolId: user.schoolId, owner: "school", bankCode: bank.code, bankName: bank.name,
    accountNumber: parseAccountNumber(parsed.data.account_number)!, accountName: parsed.data.account_name, addedBy: user.id,
  });
  if (!r.ok) return fail(r.error);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.bank_account", entity: "bank_accounts", entityId: r.id, details: { bank: bank.name } });
  return done("Bank account saved. Fee payouts go here.");
}

const PAYOUT_PROBLEM: Record<string, string> = {
  no_bank_account: "Add the school's bank account first.",
  already_open: "A payout is already on its way. You can ask again once it's paid.",
  nothing_to_pay: "There's no fee money to pay out yet.",
  too_small: "The amount is too small to pay out.",
};

/** The school asks for the fee money collected online: the whole balance, to its bank account. */
export async function requestPayout(): Promise<ActionState> {
  const { user, db } = await feeAdmin();
  if (!isAdminRole(user.role)) return fail(MONEY_OUT);
  const r = await requestFeesPayout(db, user.schoolId, user.id);
  if (!r.ok) return fail(PAYOUT_PROBLEM[r.reason ?? ""] ?? "Could not request the payout.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "fees.payout_request", entity: "payouts", entityId: String(r.payout_id), details: { gross_kobo: r.gross_kobo, fee_kobo: r.fee_kobo, net_kobo: r.net_kobo } });
  return done(`${formatKobo(Number(r.net_kobo))} requested. TapIn will send it to ${String(r.bank_name)} ****${String(r.account_last4)}.`);
}
