"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { fieldErrors } from "@/lib/validation";
import { canDecideExpense, expenseSchema } from "@/lib/payroll";
import { createExpense, decideExpense, expenseIn, payAccess, payExpense, withdrawExpense } from "@/lib/payroll-server";
import type { ActionState } from "@/components/forms/field";

const fail = (msg: string): ActionState => ({ errors: { _form: msg } });
const done = (msg: string): ActionState => { revalidatePath("/expenses"); return { ok: msg }; };

async function ctx() {
  const user = await requireSchoolArea("expenses");
  await requireFeature(user.schoolId, "expenses");
  const db = createAdminClient();
  const access = await payAccess(db, user);
  return { user, db, ...access };
}

export async function createExpenseAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, settings } = await ctx();
  if (!(await checkRateLimitShared(`expense:${user.id}`, { max: 30, windowMs: 60 * 60_000 })).ok) return fail("That's a lot of requests at once. Try again later.");
  const parsed = expenseSchema.safeParse({ spent_on: fd.get("spent_on"), category: fd.get("category"), amount: String(fd.get("amount") ?? ""), description: fd.get("description") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  if (!settings.expense_categories.includes(parsed.data.category)) return { errors: { category: "Choose a category." } };
  const file = fd.get("receipt");
  const { data: me } = await db.from("users").select("staff_id").eq("id", user.id).maybeSingle();
  const r = await createExpense(db, {
    schoolId: user.schoolId, actor: user.id, staffId: (me?.staff_id as string | null) ?? null, spentOn: parsed.data.spent_on, category: parsed.data.category,
    amount: parsed.data.amount, description: parsed.data.description, receipt: file instanceof File ? file : null,
  });
  if (!r.ok) return { errors: { receipt: r.error } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "expense.create", entity: "expenses", entityId: r.id, details: { category: parsed.data.category } });
  return done("Request sent for approval.");
}

const decideSchema = z.object({ id: z.uuid(), decision: z.enum(["approve", "reject"]), note: z.string().trim().max(300).optional() });

export async function decideExpenseAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees, settings } = await ctx();
  if (!sees) return fail("Only the Director and the Accountant can decide expenses.");
  const parsed = decideSchema.safeParse({ id: fd.get("id"), decision: fd.get("decision"), note: fd.get("note") || undefined });
  if (!parsed.success) return fail("Invalid request.");
  const e = await expenseIn(db, user.schoolId, parsed.data.id);
  if (!e) return fail("That request isn't in your school.");
  if (parsed.data.decision === "reject" && !parsed.data.note) return { errors: { note: "Say why, so they know." } };
  if (!canDecideExpense(user.role, e.amount_kobo, settings.accountant_limit_kobo)) return fail("This amount needs the Director's approval.");
  const r = await decideExpense(db, { expense: e, actor: user.id, approve: parsed.data.decision === "approve", note: parsed.data.note ?? null });
  if (!r.ok) return fail(r.error);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: `expense.${parsed.data.decision}`, entity: "expenses", entityId: e.id, details: { amount_kobo: e.amount_kobo } });
  return done(parsed.data.decision === "approve" ? "Approved." : "Rejected.");
}

export async function payExpenseAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees } = await ctx();
  if (!sees) return fail("Only the Director and the Accountant can mark expenses paid.");
  const id = z.uuid().safeParse(fd.get("id"));
  const method = z.enum(["cash", "transfer", "other"]).safeParse(fd.get("method"));
  if (!id.success) return fail("Invalid request.");
  if (!method.success) return { errors: { method: "Choose how it was paid." } };
  const e = await expenseIn(db, user.schoolId, id.data);
  if (!e) return fail("That request isn't in your school.");
  const r = await payExpense(db, { expense: e, actor: user.id, method: method.data });
  if (!r.ok) return fail(r.error);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "expense.paid", entity: "expenses", entityId: e.id, details: { method: method.data } });
  return done("Marked paid.");
}

export async function withdrawExpenseAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = z.uuid().safeParse(fd.get("id"));
  if (!id.success) return fail("Invalid request.");
  const e = await expenseIn(db, user.schoolId, id.data);
  if (!e || e.requested_by !== user.id) return fail("You can only withdraw your own requests.");
  const r = await withdrawExpense(db, { expense: e });
  if (!r.ok) return fail(r.error);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "expense.withdraw", entity: "expenses", entityId: e.id });
  return done("Request withdrawn.");
}
