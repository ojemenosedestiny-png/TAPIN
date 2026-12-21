"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea, type SchoolUser } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { schoolHas } from "@/lib/plans";
import { fieldErrors, idSchema } from "@/lib/validation";
import { normaliseNgPhone } from "@/lib/phone";
import { CATEGORIES } from "@/lib/pos";
import type { ActionState } from "@/components/forms/field";
import { BANKS, bankStorageReady, parseAccountNumber } from "@/lib/bank";
import { payoutProblem, refundProblem } from "@/lib/payouts";
import { decidePayout, queueWalletNotices, refundSale, removeBankAccount, saveBankAccount, settleVendor } from "@/lib/payouts-server";
import { processOutbox } from "@/lib/alerts";
import { formatKobo } from "@/lib/money";

/** Vendors and products are written by the server only (read-only to signed-in users), always scoped to the admin's school. */
async function walletAdmin(): Promise<{ error: string } | { user: SchoolUser; db: ReturnType<typeof createAdminClient> }> {
  const user = await requireSchoolArea("wallet");
  if (!isAdminRole(user.role)) return { error: "Only the Director or a school admin can change the tuck shop." };
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "wallet"))) return { error: "The wallet isn't part of your package." };
  return { user, db };
}

const vendorSchema = z.object({
  name: z.string().trim().min(2, "Give the shop a name, e.g. Tuck shop.").max(80),
  kind: z.enum(["tuck_shop", "canteen", "bookshop", "other"]),
  contact_phone: z.string().trim().max(20).optional().transform((v) => v || null),
  status: z.enum(["active", "inactive"]).default("active"),
  payout_schedule: z.enum(["daily", "weekly"]).default("weekly"),
  commission_percent: z.coerce.number({ message: "Enter a percentage." }).min(0, "At least 0%.").max(50, "At most 50%.")
    .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "Use at most two decimals."),
});

export async function saveVendor(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const parsed = vendorSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const phone = parsed.data.contact_phone ? normaliseNgPhone(parsed.data.contact_phone) : null;
  if (parsed.data.contact_phone && !phone) return { errors: { contact_phone: "Enter a Nigerian phone number, e.g. 0803 123 4567." } };
  const id = fd.get("id");
  const row = { ...parsed.data, contact_phone: phone, updated_at: new Date().toISOString() };
  const isEdit = typeof id === "string" && id.length > 0;
  if (isEdit && !idSchema.safeParse(id).success) return { errors: { _form: "Invalid shop." } };
  const { data, error } = isEdit
    ? await ctx.db.from("vendors").update(row).eq("id", id).eq("school_id", ctx.user.schoolId).select("id, name").single()
    : await ctx.db.from("vendors").insert({ ...row, school_id: ctx.user.schoolId }).select("id, name").single();
  if (error || !data) return { errors: { _form: "Could not save the shop. Please try again." } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: isEdit ? "vendor.update" : "vendor.create", entity: "vendors", entityId: data.id, details: { name: data.name, status: row.status } });
  revalidatePath("/wallet");
  return { ok: `${data.name} saved.` };
}

const productSchema = z.object({
  vendor_id: idSchema,
  name: z.string().trim().min(1, "Enter the item's name.").max(60),
  price: z.coerce.number({ message: "Enter the price in naira." }).positive("Enter the price in naira.").max(100_000, "At most ₦100,000.")
    .refine((n) => Number.isInteger(Math.round(n * 100)) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "Use naira and kobo, e.g. 250 or 250.50."),
  category: z.enum(CATEGORIES),
});

export async function saveProduct(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const parsed = productSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { data: vendor } = await ctx.db.from("vendors").select("id").eq("id", parsed.data.vendor_id).eq("school_id", ctx.user.schoolId).maybeSingle();
  if (!vendor) return { errors: { _form: "Choose one of your shops." } };
  const id = fd.get("id");
  const isEdit = typeof id === "string" && id.length > 0;
  if (isEdit && !idSchema.safeParse(id).success) return { errors: { _form: "Invalid item." } };
  const row = {
    vendor_id: parsed.data.vendor_id, name: parsed.data.name, price_kobo: Math.round(parsed.data.price * 100), category: parsed.data.category,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = isEdit
    ? await ctx.db.from("products").update(row).eq("id", id).eq("school_id", ctx.user.schoolId).select("id, name").single()
    : await ctx.db.from("products").insert({ ...row, school_id: ctx.user.schoolId }).select("id, name").single();
  if (error || !data) return { errors: { _form: "Could not save the item. Please try again." } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: isEdit ? "product.update" : "product.create", entity: "products", entityId: data.id, details: { name: data.name, price_kobo: row.price_kobo } });
  revalidatePath("/wallet");
  return { ok: `${data.name} saved.` };
}

/** Take an item off the till (or put it back). Past sales keep their own copy of the name and price. */
export async function toggleProduct(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return { errors: { _form: "Invalid item." } };
  const active = fd.get("active") === "true";
  const { data, error } = await ctx.db.from("products").update({ active, updated_at: new Date().toISOString() })
    .eq("id", id.data).eq("school_id", ctx.user.schoolId).select("id, name").single();
  if (error || !data) return { errors: { _form: "Could not change the item." } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: active ? "product.on" : "product.off", entity: "products", entityId: data.id, details: { name: data.name } });
  revalidatePath("/wallet");
  return { ok: active ? `${data.name} is back on the till.` : `${data.name} is off the till.` };
}

/** The school unfreezes (or freezes) a child's card, e.g. after giving them a new one. */
export async function setChildWallet(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const id = idSchema.safeParse(fd.get("wallet_id"));
  const to = fd.get("status") === "frozen" ? "frozen" : "active";
  if (!id.success) return { errors: { _form: "Invalid wallet." } };
  const { data: w } = await ctx.db.from("wallets").select("id").eq("id", id.data).eq("school_id", ctx.user.schoolId).eq("kind", "student").maybeSingle();
  if (!w) return { errors: { _form: "Invalid wallet." } };
  const { data, error } = await ctx.db.rpc("wallet_set_status", { p_wallet: id.data, p_status: to });
  if (error || !(data as { ok?: boolean } | null)?.ok) return { errors: { _form: "Could not change the card." } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: to === "frozen" ? "wallet.freeze" : "wallet.unfreeze", entity: "wallets", entityId: id.data, details: { by: "school" } });
  revalidatePath("/wallet");
  return { ok: to === "frozen" ? "Card frozen." : "Card unfrozen." };
}

const bankSchema = z.object({
  vendor_id: idSchema,
  bank_code: z.string().refine((c) => BANKS.some((b) => b.code === c), "Choose the bank."),
  account_number: z.string().trim().refine((v) => parseAccountNumber(v) !== null, "Enter the 10-digit account number."),
  account_name: z.string().trim().min(2, "Enter the name on the account.").max(120),
});

/** The shop's bank account for settlements. Stored encrypted; only the last 4 digits are ever shown. */
export async function saveVendorBank(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  if (!bankStorageReady()) return { errors: { _form: "Bank accounts can't be saved yet. TapIn needs to finish setting up payouts." } };
  const parsed = bankSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { data: vendor } = await ctx.db.from("vendors").select("id, name").eq("id", parsed.data.vendor_id).eq("school_id", ctx.user.schoolId).maybeSingle();
  if (!vendor) return { errors: { _form: "Choose one of your shops." } };
  const bank = BANKS.find((b) => b.code === parsed.data.bank_code)!;
  const r = await saveBankAccount(ctx.db, {
    schoolId: ctx.user.schoolId, owner: "vendor", vendorId: vendor.id, bankCode: bank.code, bankName: bank.name,
    accountNumber: parseAccountNumber(parsed.data.account_number)!, accountName: parsed.data.account_name, addedBy: ctx.user.id,
  });
  if (!r.ok) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "vendor.bank_account", entity: "vendors", entityId: vendor.id, details: { bank: bank.name } });
  revalidatePath("/wallet");
  return { ok: `Bank account saved for ${vendor.name}.` };
}

export async function removeVendorBank(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const id = idSchema.safeParse(fd.get("vendor_id"));
  if (!id.success) return { errors: { _form: "Invalid shop." } };
  const { data: vendor } = await ctx.db.from("vendors").select("id").eq("id", id.data).eq("school_id", ctx.user.schoolId).maybeSingle();
  if (!vendor) return { errors: { _form: "Invalid shop." } };
  if (!(await removeBankAccount(ctx.db, "vendor", vendor.id))) return { errors: { _form: "A payout to this account is still waiting. Cancel it or wait until it's paid." } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "vendor.bank_account_removed", entity: "vendors", entityId: vendor.id, details: {} });
  revalidatePath("/wallet");
  return { ok: "Bank account removed." };
}

/** Settle a shop now instead of waiting for its schedule. The payout still needs approving. */
export async function settleNow(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const id = idSchema.safeParse(fd.get("vendor_id"));
  if (!id.success) return { errors: { _form: "Invalid shop." } };
  const { data: vendor } = await ctx.db.from("vendors").select("id, name").eq("id", id.data).eq("school_id", ctx.user.schoolId).maybeSingle();
  if (!vendor) return { errors: { _form: "Invalid shop." } };
  const r = await settleVendor(ctx.db, vendor.id, ctx.user.id);
  if (!r.ok) return { errors: { _form: payoutProblem(r.reason) } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "payout.settle", entity: "payouts", entityId: String(r.payout_id), details: { vendor: vendor.name, net_kobo: r.net_kobo } });
  revalidatePath("/wallet");
  return { ok: `Settlement of ${formatKobo(Number(r.net_kobo))} for ${vendor.name} is ready to approve.` };
}

/** The school approves a payout (TapIn then sends it) or cancels it (the money goes back to the wallet). */
export async function decideSchoolPayout(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const id = idSchema.safeParse(fd.get("payout_id"));
  const action = fd.get("action") === "approve" ? "approve" : fd.get("action") === "cancel" ? "cancel" : null;
  if (!id.success || !action) return { errors: { _form: "Invalid payout." } };
  const { data: p } = await ctx.db.from("payouts").select("id, status").eq("id", id.data).eq("school_id", ctx.user.schoolId).maybeSingle();
  if (!p) return { errors: { _form: "Invalid payout." } };
  const note = typeof fd.get("note") === "string" ? String(fd.get("note")).trim().slice(0, 300) || null : null;
  const r = await decidePayout(ctx.db, p.id, action, ctx.user.id, null, action === "cancel" ? note ?? "Cancelled by the school" : null);
  if (!r.ok) return { errors: { _form: r.reason === "closed" || r.reason === "not_pending" ? "This payout has already moved on. Refresh the page." : "Could not update the payout." } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: `payout.${action}`, entity: "payouts", entityId: p.id, details: {} });
  revalidatePath("/wallet");
  return { ok: action === "approve" ? "Approved. TapIn will send the payment." : "Cancelled. The money is back in the wallet." };
}

/** The school refunds a sale (any time). The parent is told. */
export async function refundAsSchool(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const id = idSchema.safeParse(fd.get("sale_id"));
  if (!id.success) return { errors: { _form: "Invalid sale." } };
  const { data: sale } = await ctx.db.from("sales").select("id").eq("id", id.data).eq("school_id", ctx.user.schoolId).maybeSingle();
  if (!sale) return { errors: { _form: "Invalid sale." } };
  const r = await refundSale(ctx.db, sale.id, { actor: ctx.user.id });
  if (!r.ok) return { errors: { _form: refundProblem(r.reason) } };
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "sale.refund", entity: "sales", entityId: sale.id, details: { total_kobo: r.total_kobo } });
  await processOutbox(ctx.db, { schoolId: ctx.user.schoolId, limit: 10 }).catch(() => {});
  revalidatePath("/wallet");
  return { ok: `Refunded ${formatKobo(Number(r.total_kobo))} to the child's wallet.` };
}

/** End of term: every parent whose child has money in their wallet is told it carries over (or reply WITHDRAW). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function sendWalletNotices(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if ("error" in ctx) return { errors: { _form: ctx.error } };
  const n = await queueWalletNotices(ctx.db, ctx.user.schoolId);
  await writeAudit({ schoolId: ctx.user.schoolId, actorId: ctx.user.id, action: "wallet.notices", entity: "schools", entityId: ctx.user.schoolId, details: { queued: n } });
  return { ok: n ? `${n} message${n === 1 ? "" : "s"} queued for parents.` : "No child has money in their wallet, or the parents were already told today." };
}
