"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { processOutbox } from "@/lib/alerts";
import { BANKS, bankStorageReady, parseAccountNumber } from "@/lib/bank";
import { saveBankAccount } from "@/lib/payouts-server";
import { fieldErrors } from "@/lib/validation";
import {
  adjustmentSchema, categorySchema, componentSchema, monthLabel, monthStart, nairaField, percentField,
} from "@/lib/payroll";
import {
  components, decideRun, payAccess, refreshRun, runIn, savePaySettings, saveStaffPay, sendPayslips, setAdjustments, staffIn, startRun, submitRun,
} from "@/lib/payroll-server";
import type { ActionState } from "@/components/forms/field";

const fail = (msg: string): ActionState => ({ errors: { _form: msg } });
const NO_PAY = fail("Only the Director and the Accountant can do this.");

async function ctx() {
  const user = await requireSchoolArea("payroll");
  await requireFeature(user.schoolId, "payroll");
  const db = createAdminClient();
  const access = await payAccess(db, user);
  return { user, db, ...access };
}
function done(msg: string, ...paths: string[]): ActionState {
  for (const p of ["/payroll", ...paths]) revalidatePath(p);
  return { ok: msg };
}
const audit = (schoolId: string, actorId: string, action: string, entity: string, entityId: string | null, details: Record<string, unknown> = {}) =>
  writeAudit({ schoolId, actorId, action, entity, entityId, details });

// ------------------------------------------------------------------ settings

const settingsSchema = z.object({
  pension_on: z.boolean(),
  pension_employee: percentField,
  pension_employer: percentField,
  payslip_note: z.string().trim().max(300, "Keep the note under 300 characters."),
  categories: categorySchema,
  limit_on: z.boolean(),
  limit: nairaField(),
  admins_see_pay: z.boolean(),
});

export async function saveSettingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees, director, settings } = await ctx();
  if (!sees) return NO_PAY;
  const parsed = settingsSchema.safeParse({
    pension_on: fd.get("pension_on") === "on", pension_employee: String(fd.get("pension_employee") ?? ""), pension_employer: String(fd.get("pension_employer") ?? ""),
    payslip_note: String(fd.get("payslip_note") ?? ""), categories: String(fd.get("categories") ?? "").split("\n").map((c) => c.trim()).filter(Boolean),
    limit_on: fd.get("limit_on") === "on", limit: String(fd.get("limit") ?? ""), admins_see_pay: fd.get("admins_see_pay") === "on",
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const v = parsed.data;
  if (v.limit_on && !v.limit) return { errors: { limit: "Enter the limit, or turn it off." } };
  // Who else sees pay, and how much the Accountant may approve alone, are the Director's to decide.
  const adminsSeePay = director ? v.admins_see_pay : settings.admins_see_pay;
  const limit = director ? (v.limit_on ? v.limit : null) : settings.accountant_limit_kobo;
  const ok = await savePaySettings(db, user.schoolId, user.id, {
    pension_on: v.pension_on, pension_employee_bps: v.pension_employee || 800, pension_employer_bps: v.pension_employer || 1000,
    payslip_note: v.payslip_note || null, expense_categories: v.categories, accountant_limit_kobo: limit, admins_see_pay: adminsSeePay,
  });
  if (!ok) return fail("Couldn't save the settings. Try again.");
  await audit(user.schoolId, user.id, "payroll.settings", "payroll_settings", user.schoolId, { pension: v.pension_on, admins_see_pay: adminsSeePay, limit: limit != null });
  return done("Settings saved.", "/payroll/setup", "/expenses");
}

export async function saveComponentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees } = await ctx();
  if (!sees) return NO_PAY;
  const parsed = componentSchema.safeParse({ name: fd.get("name"), kind: fd.get("kind"), calc: fd.get("calc"), amount: String(fd.get("amount") ?? "") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const id = z.uuid().safeParse(fd.get("id"));
  const existing = await components(db, user.schoolId);
  if (existing.some((c) => c.name.toLowerCase() === parsed.data.name.toLowerCase() && c.id !== (id.success ? id.data : ""))) return { errors: { name: "There's already one with that name." } };
  if (!id.success && existing.length >= 30) return fail("That's the most allowances and deductions a school can have.");
  const row = { ...parsed.data, school_id: user.schoolId };
  const { data, error } = id.success
    ? await db.from("pay_components").update(row).eq("id", id.data).eq("school_id", user.schoolId).eq("active", true).select("id").maybeSingle()
    : await db.from("pay_components").insert({ ...row, sort: existing.length }).select("id").single();
  if (error || !data) return fail("Couldn't save it. Try again.");
  await audit(user.schoolId, user.id, "payroll.component", "pay_components", data.id, { name: parsed.data.name, kind: parsed.data.kind });
  return done(id.success ? "Saved." : `${parsed.data.name} added.`, "/payroll/setup", "/payroll/staff");
}

export async function removeComponentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees } = await ctx();
  if (!sees) return NO_PAY;
  const id = z.uuid().safeParse(fd.get("id"));
  if (!id.success) return fail("Invalid request.");
  // Kept (switched off) so past payslips still read the same.
  const { data, error } = await db.from("pay_components").update({ active: false }).eq("id", id.data).eq("school_id", user.schoolId).select("id, name").maybeSingle();
  if (error || !data) return fail("Couldn't remove it. Try again.");
  await audit(user.schoolId, user.id, "payroll.component", "pay_components", data.id, { name: data.name, removed: true });
  return done(`${data.name} removed. Payrolls already made keep it.`, "/payroll/setup", "/payroll/staff");
}

// ------------------------------------------------------------------ staff pay and bank

export async function saveStaffPayAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees } = await ctx();
  if (!sees) return NO_PAY;
  const staffId = z.uuid().safeParse(fd.get("staff_id"));
  if (!staffId.success || !(await staffIn(db, user.schoolId, staffId.data))) return fail("That staff member isn't in your school.");
  const basic = nairaField(10_000_000_000).safeParse(String(fd.get("basic") ?? ""));
  if (!basic.success) return { errors: { basic: basic.error.issues[0]?.message ?? "Enter the basic pay." } };
  const method = z.enum(["bank", "cash"]).safeParse(fd.get("method"));
  if (!method.success) return { errors: { method: "Choose how they're paid." } };
  const comps = await components(db, user.schoolId);
  const items: Record<string, number> = {};
  const errors: Record<string, string> = {};
  for (const c of comps) {
    const raw = String(fd.get(`c_${c.id}`) ?? "").trim();
    if (raw === "") continue; // the school's default
    const v = (c.calc === "fixed" ? nairaField(10_000_000_000) : percentField).safeParse(raw);
    if (!v.success) { errors[`c_${c.id}`] = v.error.issues[0]?.message ?? "Check this amount."; continue; }
    items[c.id] = v.data;
  }
  if (Object.keys(errors).length) return { errors };
  const ok = await saveStaffPay(db, { schoolId: user.schoolId, staffId: staffId.data, actor: user.id, basic: basic.data, items, method: method.data, onPayroll: fd.get("on_payroll") === "on" });
  if (!ok) return fail("Couldn't save the pay. Try again.");
  await audit(user.schoolId, user.id, "payroll.staff_pay", "staff_pay", staffId.data);
  return done("Pay saved. It's used from the next payroll you start or update.", "/payroll/staff", `/payroll/staff/${staffId.data}`);
}

const bankSchema = z.object({
  bank_code: z.string().refine((c) => BANKS.some((b) => b.code === c), "Choose the bank."),
  account_number: z.string().trim().refine((v) => parseAccountNumber(v) !== null, "Enter the 10-digit account number."),
  account_name: z.string().trim().min(2, "Enter the name on the account.").max(120),
});

/** A staff member's salary account. Stored encrypted; only the bank and last 4 digits are ever shown. */
export async function saveStaffBankAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees } = await ctx();
  if (!sees) return NO_PAY;
  if (!bankStorageReady()) return fail("Bank accounts can't be saved yet. TapIn needs to finish setting up bank details.");
  const staffId = z.uuid().safeParse(fd.get("staff_id"));
  if (!staffId.success || !(await staffIn(db, user.schoolId, staffId.data))) return fail("That staff member isn't in your school.");
  const parsed = bankSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const bank = BANKS.find((b) => b.code === parsed.data.bank_code)!;
  const r = await saveBankAccount(db, {
    schoolId: user.schoolId, owner: "staff", staffId: staffId.data, bankCode: bank.code, bankName: bank.name,
    accountNumber: parseAccountNumber(parsed.data.account_number)!, accountName: parsed.data.account_name, addedBy: user.id,
  });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "payroll.staff_bank", "bank_accounts", r.id, { staff: staffId.data, bank: bank.name });
  return done("Bank account saved.", "/payroll/staff", `/payroll/staff/${staffId.data}`);
}

// ------------------------------------------------------------------ runs

export async function startRunAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees } = await ctx();
  if (!sees) return NO_PAY;
  const month = monthStart(String(fd.get("month") ?? ""));
  if (!month) return { errors: { month: "Choose the month." } };
  const r = await startRun(db, { schoolId: user.schoolId, month, actor: user.id });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "payroll.start", "payroll_runs", r.id, { month, staff: r.lines });
  revalidatePath("/payroll");
  return { ok: `Payroll for ${monthLabel(month)} started with ${r.lines} staff.`, data: { id: r.id } };
}

async function runCtx(fd: FormData) {
  const c = await ctx();
  const id = z.uuid().safeParse(fd.get("run_id"));
  const run = id.success ? await runIn(c.db, c.user.schoolId, id.data) : null;
  return { ...c, run };
}

export async function refreshRunAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees, run } = await runCtx(fd);
  if (!sees) return NO_PAY;
  if (!run) return fail("That payroll isn't in your school.");
  const r = await refreshRun(db, user.schoolId, run);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "payroll.refresh", "payroll_runs", run.id, { staff: r.lines });
  return done("Worked out again from everyone's current pay.", `/payroll/run/${run.id}`);
}

export async function addAdjustmentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees, run } = await runCtx(fd);
  if (!sees) return NO_PAY;
  if (!run) return fail("That payroll isn't in your school.");
  const lineId = z.uuid().safeParse(fd.get("line_id"));
  if (!lineId.success) return fail("Invalid request.");
  const parsed = adjustmentSchema.safeParse({ label: fd.get("label"), kind: fd.get("kind"), amount: String(fd.get("amount") ?? "") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const r = await setAdjustments(db, user.schoolId, lineId.data, { add: { label: parsed.data.label, kind: parsed.data.kind, kobo: parsed.data.amount } });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "payroll.adjust", "payroll_lines", lineId.data, { kind: parsed.data.kind, label: parsed.data.label });
  return done(parsed.data.kind === "bonus" ? "Addition saved." : "Deduction saved.", `/payroll/run/${run.id}`);
}

export async function removeAdjustmentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees, run } = await runCtx(fd);
  if (!sees) return NO_PAY;
  if (!run) return fail("That payroll isn't in your school.");
  const lineId = z.uuid().safeParse(fd.get("line_id"));
  const at = z.coerce.number().int().min(0).max(20).safeParse(fd.get("at"));
  if (!lineId.success || !at.success) return fail("Invalid request.");
  const r = await setAdjustments(db, user.schoolId, lineId.data, { removeAt: at.data });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "payroll.adjust", "payroll_lines", lineId.data, { removed: true });
  return done("Removed.", `/payroll/run/${run.id}`);
}

export async function submitRunAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees, run } = await runCtx(fd);
  if (!sees) return NO_PAY;
  if (!run) return fail("That payroll isn't in your school.");
  const { data: school } = await db.from("schools").select("name").eq("id", user.schoolId).single();
  const r = await submitRun(db, { schoolId: user.schoolId, run, actor: user.id, schoolName: school?.name ?? "School" });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "payroll.submit", "payroll_runs", run.id, { month: run.month });
  if (r.told) await processOutbox(db, { schoolId: user.schoolId, limit: 10 }).catch(() => undefined);
  return done(r.told ? "Submitted. The Director has been sent a WhatsApp to approve it." : "Submitted. The Director can approve it here.", `/payroll/run/${run.id}`);
}

const decideSchema = z.object({ action: z.enum(["approve", "return", "paid", "cancel"]), note: z.string().trim().max(500).optional() });

export async function decideRunAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees, director, run } = await runCtx(fd);
  if (!sees) return NO_PAY;
  if (!run) return fail("That payroll isn't in your school.");
  const parsed = decideSchema.safeParse({ action: fd.get("action"), note: fd.get("note") ?? undefined });
  if (!parsed.success) return fail("Invalid request.");
  const { action, note } = parsed.data;
  if ((action === "approve" || action === "return") && !director) return fail("Only the Director can approve or send back the payroll.");
  if (action === "return" && !note) return { errors: { note: "Say what needs changing." } };
  const r = await decideRun(db, { run, actor: user.id, action, note });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, `payroll.${action}`, "payroll_runs", run.id, { month: run.month });
  const msg = { approve: "Approved. You can now send payslips and download the bank file.", return: "Sent back with your note.", paid: "Marked paid.", cancel: "Payroll cancelled." }[action];
  return done(msg, `/payroll/run/${run.id}`, "/my-pay");
}

export async function sendPayslipsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, sees, run } = await runCtx(fd);
  if (!sees) return NO_PAY;
  if (!run) return fail("That payroll isn't in your school.");
  const { data: school } = await db.from("schools").select("name").eq("id", user.schoolId).single();
  const r = await sendPayslips(db, { schoolId: user.schoolId, run, schoolName: school?.name ?? "School" });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "payroll.payslips", "payroll_runs", run.id, { queued: r.queued, no_phone: r.noPhone });
  if (r.queued) await processOutbox(db, { schoolId: user.schoolId, limit: 50 }).catch(() => undefined);
  const extra = r.noPhone ? ` ${r.noPhone} ${r.noPhone === 1 ? "has" : "have"} no phone number on their staff record.` : "";
  return done(r.queued ? `${r.queued} payslip${r.queued === 1 ? "" : "s"} sent by WhatsApp.${extra}` : `No new payslips to send.${extra}`, `/payroll/run/${run.id}`);
}
