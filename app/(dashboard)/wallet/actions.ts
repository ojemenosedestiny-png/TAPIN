"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { schoolHas } from "@/lib/plans";
import { fieldErrors, idSchema } from "@/lib/validation";
import { normaliseNgPhone } from "@/lib/phone";
import { CATEGORIES } from "@/lib/pos";
import type { ActionState } from "@/components/forms/field";

/** Vendors and products are written by the server only (read-only to signed-in users), always scoped to the admin's school. */
async function walletAdmin() {
  const user = await requireSchoolArea("wallet");
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "wallet"))) return null;
  return { user, db };
}

const vendorSchema = z.object({
  name: z.string().trim().min(2, "Give the shop a name, e.g. Tuck shop.").max(80),
  kind: z.enum(["tuck_shop", "canteen", "bookshop", "other"]),
  contact_phone: z.string().trim().max(20).optional().transform((v) => v || null),
  status: z.enum(["active", "inactive"]).default("active"),
});

export async function saveVendor(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await walletAdmin();
  if (!ctx) return { errors: { _form: "The wallet isn't part of your package." } };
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
  if (!ctx) return { errors: { _form: "The wallet isn't part of your package." } };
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
  if (!ctx) return { errors: { _form: "The wallet isn't part of your package." } };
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
  if (!ctx) return { errors: { _form: "The wallet isn't part of your package." } };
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
