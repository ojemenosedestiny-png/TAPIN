"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { myChildren } from "@/lib/parent-children";
import { schoolHas } from "@/lib/plans";
import { idSchema } from "@/lib/validation";
import { parseNairaToKobo } from "@/lib/money";
import { CATEGORIES } from "@/lib/pos";
import { freezeWallets, unfreezeWallets } from "@/lib/pos-server";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";

export type WalletControlsState = { ok?: string; error?: string; errors?: Record<string, string> };

const MAX_KOBO = 10_000_000; // ₦100,000, the database's limit

/** Blank = the school's default (daily limit) or no alert (low balance). */
function optionalNaira(v: FormDataEntryValue | null): { ok: true; kobo: number | null } | { ok: false } {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) return { ok: true, kobo: null };
  if (/^0+(\.0+)?$/.test(s)) return { ok: true, kobo: 0 };
  const kobo = parseNairaToKobo(s);
  return kobo !== null && kobo <= MAX_KOBO ? { ok: true, kobo } : { ok: false };
}

/** One of the signed-in parent's own children, at a school with the wallet switched on. */
async function myWalletChild(studentId: unknown) {
  const id = idSchema.safeParse(studentId);
  if (!id.success) return null;
  const me = await myChildren();
  const kid = me?.students.find((s) => s.id === id.data);
  if (!me || !kid) return null;
  const db = createAdminClient();
  if (!(await schoolHas(db, kid.school_id, "wallet"))) return null;
  return { me, kid, db };
}

/** A parent's tuck-shop rules for one child: daily limit, low-balance alert, blocked categories and items, purchase alerts. */
export async function saveSpendingRules(_prev: WalletControlsState, fd: FormData): Promise<WalletControlsState> {
  const ctx = await myWalletChild(fd.get("student_id"));
  if (!ctx) return { error: "We couldn't find that child." };
  if (!(await checkRateLimitShared(`parent-wallet:${ctx.me.userId}`, { max: 30, windowMs: 60 * 60_000 })).ok) return { error: "Too many changes. Please try again later." };

  const daily = optionalNaira(fd.get("daily_limit"));
  const low = optionalNaira(fd.get("low_balance"));
  const errors: Record<string, string> = {};
  if (!daily.ok) errors.daily_limit = "Enter an amount in naira, e.g. 1500, or leave it blank.";
  if (!low.ok) errors.low_balance = "Enter an amount in naira, e.g. 500, or leave it blank.";
  const cats = z.array(z.enum(CATEGORIES)).max(CATEGORIES.length).safeParse(fd.getAll("blocked_categories"));
  const prods = z.array(idSchema).max(100).safeParse(fd.getAll("blocked_products"));
  const alerts = z.enum(["each", "off"]).safeParse(fd.get("purchase_alerts"));
  if (!cats.success || !prods.success || !alerts.success) errors._form = "Please check your choices and try again.";
  if (Object.keys(errors).length || !daily.ok || !low.ok || !cats.success || !prods.success || !alerts.success) return { errors };

  // Only items sold at this child's school can be blocked.
  let blockedProducts: string[] = [];
  if (prods.data.length) {
    const { data } = await ctx.db.from("products").select("id").eq("school_id", ctx.kid.school_id).in("id", prods.data);
    blockedProducts = (data ?? []).map((p) => p.id as string);
  }
  const { error } = await ctx.db.from("spending_rules").upsert({
    student_id: ctx.kid.id, school_id: ctx.kid.school_id,
    daily_limit_kobo: daily.kobo, low_balance_kobo: low.kobo,
    blocked_categories: [...new Set(cats.data)], blocked_products: blockedProducts, purchase_alerts: alerts.data,
    updated_by_guardian: ctx.kid.guardian_id, updated_at: new Date().toISOString(),
  }, { onConflict: "student_id" });
  if (error) {
    console.error("spending rules", error);
    return { error: "Could not save. Please try again." };
  }
  await ctx.db.from("audit_logs").insert({
    school_id: ctx.kid.school_id, actor_id: null, action: "spending_rules.update", entity: "students", entity_id: ctx.kid.id,
    details: { by: "parent", guardian_id: ctx.kid.guardian_id, daily_limit_kobo: daily.kobo, low_balance_kobo: low.kobo, blocked_categories: cats.data, blocked_products: blockedProducts.length, purchase_alerts: alerts.data },
  }).then(({ error: e }) => e && console.error("spending rules audit", e));
  revalidatePath("/parent");
  return { ok: "Saved. The tuck shop uses these rules from the next sale." };
}

/** Freeze the card for the tuck shop (lost or misused), or unfreeze it. The gate still works either way. */
export async function setCardFrozen(_prev: WalletControlsState, fd: FormData): Promise<WalletControlsState> {
  const ctx = await myWalletChild(fd.get("student_id"));
  if (!ctx) return { error: "We couldn't find that child." };
  if (!(await checkRateLimitShared(`parent-wallet:${ctx.me.userId}`, { max: 30, windowMs: 60 * 60_000 })).ok) return { error: "Too many changes. Please try again later." };
  const freeze = fd.get("freeze") === "true";
  const { data: st } = await ctx.db.from("students").select("first_name").eq("id", ctx.kid.id).single();
  const kids = [{ id: ctx.kid.id, first: (st?.first_name as string) ?? "", schoolId: ctx.kid.school_id }];
  const [r] = freeze ? await freezeWallets(ctx.db, kids) : await unfreezeWallets(ctx.db, kids);
  if (!r?.ok) return { error: "Could not change the card. Please try again." };
  revalidatePath("/parent");
  return { ok: freeze ? "Card frozen. The tuck shop will refuse it until you unfreeze it." : "Card unfrozen." };
}
