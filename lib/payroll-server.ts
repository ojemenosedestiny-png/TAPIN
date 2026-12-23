/**
 * Payroll and expenses (server only). Pay is worked out here and kept as a monthly record; TapIn never moves the
 * money. Bank numbers are decrypted only for the bank file, which is built in memory and never stored.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bankStorageReady, decryptAccount } from "@/lib/bank";
import { normaliseNgPhone } from "@/lib/phone";
import { localDate } from "@/lib/time";
import { SITE_URL } from "@/lib/site";
import { buildSheet } from "@/lib/excel";
import {
  BANK_HEADERS, DEFAULT_SETTINGS, MAX_ADJUSTMENTS, MAX_RECEIPT_BYTES, PAYSLIP_LINK_DAYS, approvalText, bankRow, monthEnd, monthLabel, narration,
  payslipText, receiptExt, receiptLooksRight, seesPay, workOutPay,
  type Adjustment, type Attendance, type ExpenseStatus, type LineItem, type PayComponent, type PaySettings, type RunStatus,
} from "@/lib/payroll";

type Db = SupabaseClient;
export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
export const RECEIPT_BUCKET = "expenses";

export const todayIn = (tz: string) => localDate(new Date(), tz);
export const hashPayslipToken = (token: string) => createHash("sha256").update(`payslip:${token}`).digest("hex");

// ------------------------------------------------------------------ settings and access

export async function paySettings(db: Db, schoolId: string): Promise<PaySettings> {
  const { data } = await db.from("payroll_settings")
    .select("pension_on, pension_employee_bps, pension_employer_bps, payslip_note, expense_categories, accountant_limit_kobo, admins_see_pay")
    .eq("school_id", schoolId).maybeSingle();
  if (!data) return DEFAULT_SETTINGS;
  return { ...(data as PaySettings), accountant_limit_kobo: data.accountant_limit_kobo == null ? null : Number(data.accountant_limit_kobo) };
}

export async function savePaySettings(db: Db, schoolId: string, actor: string, s: Partial<PaySettings>): Promise<boolean> {
  const { error } = await db.from("payroll_settings").upsert({ school_id: schoolId, ...s, updated_by: actor, updated_at: new Date().toISOString() }, { onConflict: "school_id" });
  if (error) console.error("payroll settings", error.code);
  return !error;
}

/** Whether this login may see the school's pay (and approve, for the Director). */
export async function payAccess(db: Db, user: { schoolId: string; role: string }) {
  const settings = await paySettings(db, user.schoolId);
  return { sees: seesPay(user.role, settings.admins_see_pay), director: user.role === "director", settings };
}

export async function components(db: Db, schoolId: string): Promise<PayComponent[]> {
  const { data } = await db.from("pay_components").select("id, name, kind, calc, default_kobo, default_bps, sort, active").eq("school_id", schoolId).eq("active", true).order("sort").order("name");
  return ((data ?? []) as PayComponent[]).map((c) => ({ ...c, default_kobo: Number(c.default_kobo) }));
}

// ------------------------------------------------------------------ staff pay

export type StaffPayRow = {
  id: string; name: string; phone: string | null; basic: number; items: Record<string, number>; method: "bank" | "cash"; onPayroll: boolean; set: boolean;
  bank: { name: string; last4: string; accountName: string } | null;
};

export async function staffPayList(db: Db, schoolId: string): Promise<StaffPayRow[]> {
  const [{ data: staff }, { data: pay }, { data: banks }] = await Promise.all([
    db.from("staff").select("id, name, phone").eq("school_id", schoolId).eq("status", "active").order("name").limit(2000),
    db.from("staff_pay").select("staff_id, basic_kobo, items, method, on_payroll").eq("school_id", schoolId).limit(2000),
    db.from("bank_accounts").select("staff_id, bank_name, account_last4, account_name").eq("school_id", schoolId).eq("owner", "staff").eq("status", "active").limit(2000),
  ]);
  const payBy = new Map((pay ?? []).map((p) => [p.staff_id as string, p]));
  const bankBy = new Map((banks ?? []).map((b) => [b.staff_id as string, b]));
  return (staff ?? []).map((s) => {
    const p = payBy.get(s.id), b = bankBy.get(s.id);
    return {
      id: s.id, name: s.name, phone: s.phone ?? null, basic: Number(p?.basic_kobo ?? 0), items: (p?.items as Record<string, number>) ?? {},
      method: (p?.method as "bank" | "cash") ?? "bank", onPayroll: p ? !!p.on_payroll : true, set: !!p,
      bank: b ? { name: b.bank_name as string, last4: b.account_last4 as string, accountName: b.account_name as string } : null,
    };
  });
}

export async function saveStaffPay(db: Db, o: { schoolId: string; staffId: string; actor: string; basic: number; items: Record<string, number>; method: "bank" | "cash"; onPayroll: boolean }): Promise<boolean> {
  const { error } = await db.from("staff_pay").upsert({
    staff_id: o.staffId, school_id: o.schoolId, basic_kobo: o.basic, items: o.items, method: o.method, on_payroll: o.onPayroll, updated_by: o.actor, updated_at: new Date().toISOString(),
  }, { onConflict: "staff_id" });
  if (error) console.error("staff pay", error.code);
  return !error;
}

export async function staffIn(db: Db, schoolId: string, staffId: string) {
  const { data } = await db.from("staff").select("id, name, phone").eq("id", staffId).eq("school_id", schoolId).maybeSingle();
  return data as { id: string; name: string; phone: string | null } | null;
}

// ------------------------------------------------------------------ runs

export type RunRow = {
  id: string; month: string; status: RunStatus; staff_count: number; gross_kobo: number; deductions_kobo: number; net_kobo: number; employer_kobo: number;
  submitted_at: string | null; approved_at: string | null; paid_at: string | null; returned_note: string | null; payslips_sent_at: string | null; created_at: string;
  attendance_from: string | null; attendance_to: string | null;
};
const RUN_COLS = "id, month, status, staff_count, gross_kobo, deductions_kobo, net_kobo, employer_kobo, submitted_at, approved_at, paid_at, returned_note, payslips_sent_at, created_at, attendance_from, attendance_to";
const numRun = (r: Record<string, unknown>): RunRow => ({
  ...(r as RunRow), gross_kobo: Number(r.gross_kobo), deductions_kobo: Number(r.deductions_kobo), net_kobo: Number(r.net_kobo), employer_kobo: Number(r.employer_kobo),
});

export async function runs(db: Db, schoolId: string): Promise<RunRow[]> {
  const { data } = await db.from("payroll_runs").select(RUN_COLS).eq("school_id", schoolId).order("month", { ascending: false }).order("created_at", { ascending: false }).limit(60);
  return (data ?? []).map(numRun);
}

export async function runIn(db: Db, schoolId: string, runId: string): Promise<RunRow | null> {
  const { data } = await db.from("payroll_runs").select(RUN_COLS).eq("id", runId).eq("school_id", schoolId).maybeSingle();
  return data ? numRun(data) : null;
}

export type LineRow = {
  id: string; staff_id: string | null; staff_name: string; basic_kobo: number; items: LineItem[]; adjustments: Adjustment[]; gross_kobo: number; deductions_kobo: number;
  net_kobo: number; employer_pension_kobo: number; attendance: Partial<Attendance>; method: "bank" | "cash"; bank_name: string | null; account_last4: string | null;
};
const LINE_COLS = "id, staff_id, staff_name, basic_kobo, items, adjustments, gross_kobo, deductions_kobo, net_kobo, employer_pension_kobo, attendance, method, bank_name, account_last4";
const numLine = (l: Record<string, unknown>): LineRow => ({
  ...(l as LineRow), basic_kobo: Number(l.basic_kobo), gross_kobo: Number(l.gross_kobo), deductions_kobo: Number(l.deductions_kobo), net_kobo: Number(l.net_kobo),
  employer_pension_kobo: Number(l.employer_pension_kobo),
});

export async function runLines(db: Db, runId: string): Promise<LineRow[]> {
  const { data } = await db.from("payroll_lines").select(LINE_COLS).eq("run_id", runId).order("staff_name").limit(2000);
  return (data ?? []).map(numLine);
}

/** Card-tap attendance for the month so far (school days, present, late, absent), for each staff member. */
async function attendanceFor(db: Db, schoolId: string, from: string, to: string): Promise<Map<string, Attendance>> {
  const { data, error } = await db.rpc("payroll_attendance", { p_school: schoolId, p_from: from, p_to: to });
  if (error) { console.error("payroll attendance", error.code); return new Map(); }
  return new Map(((data ?? []) as (Attendance & { staff_id: string })[]).map((r) => [r.staff_id, { school_days: r.school_days, present: r.present, late: r.late, absent: r.absent }]));
}

/** The lines for a run, from everyone's pay as it stands now (one-off changes kept by staff member). */
async function buildLines(db: Db, schoolId: string, run: { id: string; month: string }, keep: Map<string, Adjustment[]>) {
  const [list, comps, settings] = await Promise.all([staffPayList(db, schoolId), components(db, schoolId), paySettings(db, schoolId)]);
  const att = await attendanceFor(db, schoolId, run.month, monthEnd(run.month));
  const { data: banks } = await db.from("bank_accounts").select("id, staff_id, bank_name, account_last4").eq("school_id", schoolId).eq("owner", "staff").eq("status", "active").limit(2000);
  const bankBy = new Map((banks ?? []).map((b) => [b.staff_id as string, b]));
  const rows = [];
  for (const s of list) {
    if (!s.set || !s.onPayroll || s.basic <= 0) continue;
    const adjustments = keep.get(s.id) ?? [];
    const w = workOutPay({ basicKobo: s.basic, components: comps, own: s.items, settings, adjustments });
    const b = s.method === "bank" ? bankBy.get(s.id) : undefined;
    rows.push({
      run_id: run.id, school_id: schoolId, staff_id: s.id, staff_name: s.name, basic_kobo: s.basic, items: w.items, adjustments,
      gross_kobo: w.gross, deductions_kobo: w.deductions, net_kobo: w.net, employer_pension_kobo: w.employerPension,
      attendance: att.get(s.id) ?? {}, method: s.method, bank_account_id: b?.id ?? null, bank_name: b?.bank_name ?? null, account_last4: b?.account_last4 ?? null,
    });
  }
  return rows;
}

export async function startRun(db: Db, o: { schoolId: string; month: string; actor: string }): Promise<Result<{ id: string; lines: number }>> {
  const { data: existing } = await db.from("payroll_runs").select("id").eq("school_id", o.schoolId).eq("month", o.month).neq("status", "cancelled").maybeSingle();
  if (existing) return { ok: false, error: `There's already a payroll for ${monthLabel(o.month)}.` };
  const { data: run, error } = await db.from("payroll_runs").insert({
    school_id: o.schoolId, month: o.month, prepared_by: o.actor, attendance_from: o.month, attendance_to: monthEnd(o.month),
  }).select("id").single();
  if (error || !run) return { ok: false, error: error?.code === "23505" ? `There's already a payroll for ${monthLabel(o.month)}.` : "Couldn't start the payroll. Try again." };
  const rows = await buildLines(db, o.schoolId, { id: run.id, month: o.month }, new Map());
  if (rows.length) {
    const { error: e2 } = await db.from("payroll_lines").insert(rows);
    if (e2) {
      console.error("payroll lines", e2.code);
      await db.from("payroll_runs").delete().eq("id", run.id);
      return { ok: false, error: "Couldn't work out the pay. Try again." };
    }
  }
  return { ok: true, id: run.id, lines: rows.length };
}

/** A draft run, worked out again from the current pay set-up. One-off changes stay. */
export async function refreshRun(db: Db, schoolId: string, run: RunRow): Promise<Result<{ lines: number }>> {
  if (run.status !== "draft") return { ok: false, error: "Only a payroll being prepared can be updated." };
  const old = await runLines(db, run.id);
  const keep = new Map(old.filter((l) => l.staff_id && l.adjustments.length).map((l) => [l.staff_id as string, l.adjustments]));
  const rows = await buildLines(db, schoolId, run, keep);
  const { error: e1 } = await db.from("payroll_lines").delete().eq("run_id", run.id);
  if (e1) return { ok: false, error: "Couldn't update the payroll. Try again." };
  if (rows.length) {
    const { error } = await db.from("payroll_lines").insert(rows);
    if (error) { console.error("payroll refresh", error.code); return { ok: false, error: "Couldn't update the payroll. Try again." }; }
  }
  return { ok: true, lines: rows.length };
}

/** Add or remove a one-off bonus or deduction on a draft line. */
export async function setAdjustments(db: Db, schoolId: string, lineId: string, change: { add?: Adjustment; removeAt?: number }): Promise<Result> {
  const { data } = await db.from("payroll_lines").select(`${LINE_COLS}, run_id, payroll_runs(status)`).eq("id", lineId).eq("school_id", schoolId).maybeSingle();
  if (!data) return { ok: false, error: "That line isn't in this payroll." };
  if ((data.payroll_runs as unknown as { status: string } | null)?.status !== "draft") return { ok: false, error: "This payroll is locked." };
  const line = numLine(data);
  const list = [...line.adjustments];
  if (change.add) {
    if (list.length >= MAX_ADJUSTMENTS) return { ok: false, error: `Up to ${MAX_ADJUSTMENTS} one-off changes per person.` };
    list.push(change.add);
  }
  if (change.removeAt != null) {
    if (change.removeAt < 0 || change.removeAt >= list.length) return { ok: false, error: "That change isn't there." };
    list.splice(change.removeAt, 1);
  }
  const bonus = (xs: Adjustment[]) => xs.filter((a) => a.kind === "bonus").reduce((s, a) => s + a.kobo, 0);
  const minus = (xs: Adjustment[]) => xs.filter((a) => a.kind === "deduction").reduce((s, a) => s + a.kobo, 0);
  const gross = line.gross_kobo - bonus(line.adjustments) + bonus(list);
  const deductions = line.deductions_kobo - minus(line.adjustments) + minus(list);
  if (gross - deductions < 0) return { ok: false, error: "That would make the net pay less than nothing." };
  const { error } = await db.from("payroll_lines").update({ adjustments: list, gross_kobo: gross, deductions_kobo: deductions, net_kobo: gross - deductions }).eq("id", lineId);
  if (error) { console.error("payroll adjust", error.code); return { ok: false, error: "Couldn't save the change. Try again." }; }
  return { ok: true };
}

/** Who to tell when a payroll is waiting: the Director's own number(s). */
/** The Director's WhatsApp numbers: Directors' staff records, and the director number in lesson settings. */
export async function directorPhones(db: Db, schoolId: string): Promise<string[]> {
  const [{ data: dirs }, { data: ls }] = await Promise.all([
    db.from("school_members").select("staff:staff_id(phone)").eq("school_id", schoolId).eq("role", "director").limit(10),
    db.from("lesson_settings").select("director_phone").eq("school_id", schoolId).maybeSingle(),
  ]);
  const raw = [...(dirs ?? []).map((d) => (d.staff as unknown as { phone: string | null } | null)?.phone ?? null), (ls?.director_phone as string | null) ?? null];
  return [...new Set(raw.map((p) => normaliseNgPhone(p)).filter((p): p is string => !!p))];
}

export async function submitRun(db: Db, o: { schoolId: string; run: RunRow; actor: string; schoolName: string }): Promise<Result<{ told: number }>> {
  if (o.run.status !== "draft") return { ok: false, error: "This payroll has already been submitted." };
  const lines = await runLines(db, o.run.id);
  if (!lines.length) return { ok: false, error: "There's nobody on this payroll yet. Set up staff pay first." };
  const noBank = lines.filter((l) => l.method === "bank" && !l.account_last4);
  if (noBank.length) return { ok: false, error: `${noBank.length} staff paid by bank ${noBank.length === 1 ? "has" : "have"} no bank account: ${noBank.slice(0, 3).map((l) => l.staff_name).join(", ")}${noBank.length > 3 ? "…" : ""}. Add it or pay them in cash.` };
  const now = new Date().toISOString();
  const { data, error } = await db.from("payroll_runs").update({ status: "submitted", submitted_by: o.actor, submitted_at: now, returned_note: null })
    .eq("id", o.run.id).eq("status", "draft").select("id, net_kobo, staff_count").maybeSingle();
  if (error || !data) return { ok: false, error: "Couldn't submit the payroll. Try again." };
  const phones = await directorPhones(db, o.schoolId);
  const month = monthLabel(o.run.month);
  const url = `${SITE_URL}/payroll/run/${o.run.id}`;
  const net = Number(data.net_kobo), staff = Number(data.staff_count);
  const rows = phones.map((phone) => ({
    school_id: o.schoolId, phone, type: "payroll_approval", message: approvalText({ month, staff, net, school: o.schoolName, url }),
    vars: { 1: o.schoolName, 2: month, 3: String(staff), 4: url }, dedupe_key: `payroll_approval:${o.run.id}:${now}:${phone}`,
  }));
  if (rows.length) {
    const { error: e2 } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
    if (e2) console.error("payroll approval message", e2.code);
  }
  return { ok: true, told: rows.length };
}

const PAYROLL_ERRORS: Record<string, string> = {
  not_director: "Only the Director can approve the payroll.", bad_transition: "The payroll has moved on. Refresh the page.", run_locked: "This payroll is locked.",
};
function dbError(e: { message?: string } | null, fallback: string): string {
  const key = Object.keys(PAYROLL_ERRORS).find((k) => e?.message?.includes(k));
  return key ? PAYROLL_ERRORS[key] : fallback;
}

export async function decideRun(db: Db, o: { run: RunRow; actor: string; action: "approve" | "return" | "paid" | "cancel"; note?: string }): Promise<Result> {
  const now = new Date().toISOString();
  const want: Record<typeof o.action, { from: RunStatus; patch: Record<string, unknown> }> = {
    approve: { from: "submitted", patch: { status: "approved", approved_by: o.actor, approved_at: now } },
    return: { from: "submitted", patch: { status: "draft", returned_note: o.note ?? null, submitted_at: null, submitted_by: null } },
    paid: { from: "approved", patch: { status: "paid", paid_by: o.actor, paid_at: now } },
    cancel: { from: "draft", patch: { status: "cancelled" } },
  };
  const w = want[o.action];
  if (o.run.status !== w.from) return { ok: false, error: "The payroll has moved on. Refresh the page." };
  const { data, error } = await db.from("payroll_runs").update(w.patch).eq("id", o.run.id).eq("status", w.from).select("id").maybeSingle();
  if (error || !data) return { ok: false, error: dbError(error, "Couldn't save. Try again.") };
  return { ok: true };
}

/** One WhatsApp per staff member with a private link to their payslip. Lines already sent are skipped. */
export async function sendPayslips(db: Db, o: { schoolId: string; run: RunRow; schoolName: string }): Promise<Result<{ queued: number; noPhone: number }>> {
  if (o.run.status !== "approved" && o.run.status !== "paid") return { ok: false, error: "Approve the payroll first." };
  const lines = await runLines(db, o.run.id);
  const { data: sent } = await db.from("payslip_links").select("line_id").in("line_id", lines.map((l) => l.id).slice(0, 2000));
  const done = new Set((sent ?? []).map((s) => s.line_id as string));
  const staffIds = lines.map((l) => l.staff_id).filter((x): x is string => !!x);
  const { data: staff } = staffIds.length ? await db.from("staff").select("id, phone").in("id", staffIds) : { data: [] };
  const phoneBy = new Map((staff ?? []).map((s) => [s.id as string, normaliseNgPhone(s.phone as string | null)]));
  const month = monthLabel(o.run.month);
  const expires = new Date(Date.now() + PAYSLIP_LINK_DAYS * 86_400_000).toISOString();
  let queued = 0, noPhone = 0;
  for (const l of lines) {
    if (done.has(l.id)) continue;
    const phone = l.staff_id ? phoneBy.get(l.staff_id) : null;
    if (!phone) { noPhone++; continue; }
    const token = randomBytes(24).toString("base64url");
    const { error: e1 } = await db.from("payslip_links").insert({ line_id: l.id, school_id: o.schoolId, token_hash: hashPayslipToken(token), expires_at: expires });
    if (e1) { console.error("payslip link", e1.code); continue; }
    const url = `${SITE_URL}/payslip/${token}`;
    const first = l.staff_name.split(/\s+/)[0] || l.staff_name;
    const { error: e2 } = await db.from("sms_logs").upsert({
      school_id: o.schoolId, phone, type: "payslip", message: payslipText({ name: first, month, net: l.net_kobo, school: o.schoolName, url }),
      vars: { 1: first, 2: month, 3: o.schoolName, 4: url }, dedupe_key: `payslip:${l.id}`,
    }, { onConflict: "dedupe_key", ignoreDuplicates: true });
    if (e2) { console.error("payslip message", e2.code); continue; }
    queued++;
  }
  await db.from("payroll_runs").update({ payslips_sent_at: new Date().toISOString() }).eq("id", o.run.id);
  return { ok: true, queued, noPhone };
}

/** The bank file: approved bank lines with full account numbers, built in memory. Null if it can't be made. */
export async function bankFile(db: Db, o: { schoolId: string; run: RunRow; schoolName: string }): Promise<Result<{ file: ArrayBuffer; name: string; rows: number }>> {
  if (o.run.status !== "approved" && o.run.status !== "paid") return { ok: false, error: "The bank file is ready once the Director approves the payroll." };
  if (!bankStorageReady()) return { ok: false, error: "Bank details can't be read on this server." };
  const { data } = await db.from("payroll_lines").select("staff_name, net_kobo, bank_account_id").eq("run_id", o.run.id).eq("method", "bank").not("bank_account_id", "is", null).order("staff_name").limit(2000);
  const ids = (data ?? []).map((l) => l.bank_account_id as string);
  const { data: banks } = ids.length
    ? await db.from("bank_accounts").select("id, account_name, account_number_enc, bank_name, bank_code").in("id", ids).eq("school_id", o.schoolId).eq("owner", "staff")
    : { data: [] };
  const by = new Map((banks ?? []).map((b) => [b.id as string, b]));
  const note = narration(o.schoolName, o.run.month);
  const rows: (string | number)[][] = [];
  for (const l of data ?? []) {
    const b = by.get(l.bank_account_id as string);
    if (!b) continue;
    rows.push(bankRow({ accountName: b.account_name as string, accountNumber: decryptAccount(b.account_number_enc as string), bank: b.bank_name as string, bankCode: b.bank_code as string, netKobo: Number(l.net_kobo), narration: note, staff: l.staff_name as string }));
  }
  const file = await buildSheet("Salaries", BANK_HEADERS, rows);
  return { ok: true, file, name: `salaries-${o.run.month.slice(0, 7)}.xlsx`, rows: rows.length };
}

// ------------------------------------------------------------------ payslips

export type PayslipView = {
  line: LineRow; month: string; status: RunStatus; schoolId: string; note: string | null; paidAt: string | null;
};

export async function payslipForLine(db: Db, schoolId: string, lineId: string): Promise<PayslipView | null> {
  const { data } = await db.from("payroll_lines").select(`${LINE_COLS}, payroll_runs(month, status, paid_at)`).eq("id", lineId).eq("school_id", schoolId).maybeSingle();
  if (!data) return null;
  const run = data.payroll_runs as unknown as { month: string; status: RunStatus; paid_at: string | null };
  const s = await paySettings(db, schoolId);
  return { line: numLine(data), month: run.month, status: run.status, schoolId, note: s.payslip_note, paidAt: run.paid_at };
}

/** A staff member's own approved payslips, newest first. */
export async function myPayslips(db: Db, schoolId: string, staffId: string) {
  const { data } = await db.from("payroll_lines").select("id, net_kobo, gross_kobo, payroll_runs!inner(month, status)").eq("school_id", schoolId).eq("staff_id", staffId)
    .in("payroll_runs.status", ["approved", "paid"]).limit(60);
  return (data ?? []).map((l) => {
    const r = l.payroll_runs as unknown as { month: string; status: RunStatus };
    return { id: l.id as string, net: Number(l.net_kobo), gross: Number(l.gross_kobo), month: r.month, status: r.status };
  }).sort((a, b) => b.month.localeCompare(a.month));
}

/** The payslip a private link opens, or why it doesn't. */
export async function payslipByToken(db: Db, token: string): Promise<{ ok: true; view: PayslipView } | { ok: false; why: "expired" | "unknown" }> {
  if (!/^[A-Za-z0-9_-]{30,64}$/.test(token)) return { ok: false, why: "unknown" };
  const { data: link } = await db.from("payslip_links").select("id, line_id, school_id, expires_at, opened_at").eq("token_hash", hashPayslipToken(token)).maybeSingle();
  if (!link) return { ok: false, why: "unknown" };
  if (Date.parse(link.expires_at as string) <= Date.now()) return { ok: false, why: "expired" };
  const view = await payslipForLine(db, link.school_id as string, link.line_id as string);
  if (!view || (view.status !== "approved" && view.status !== "paid")) return { ok: false, why: "unknown" };
  if (!link.opened_at) await db.from("payslip_links").update({ opened_at: new Date().toISOString() }).eq("id", link.id);
  return { ok: true, view };
}

// ------------------------------------------------------------------ expenses

export type ExpenseRow = {
  id: string; spent_on: string; category: string; amount_kobo: number; description: string; status: ExpenseStatus; receipt_path: string | null; receipt_name: string | null;
  decision_note: string | null; decided_at: string | null; paid_at: string | null; paid_method: string | null; created_at: string; requested_by: string | null; who: string | null;
};
const EXP_COLS = "id, spent_on, category, amount_kobo, description, status, receipt_path, receipt_name, decision_note, decided_at, paid_at, paid_method, created_at, requested_by, users:requested_by(name)";
const numExp = (e: Record<string, unknown>): ExpenseRow => ({ ...(e as ExpenseRow), amount_kobo: Number(e.amount_kobo), who: (e.users as { name: string } | null)?.name ?? null });

export async function expenses(db: Db, schoolId: string, o: { mine?: string; from?: string; to?: string; status?: ExpenseStatus[] } = {}): Promise<ExpenseRow[]> {
  let q = db.from("expenses").select(EXP_COLS).eq("school_id", schoolId);
  if (o.mine) q = q.eq("requested_by", o.mine);
  if (o.from) q = q.gte("spent_on", o.from);
  if (o.to) q = q.lte("spent_on", o.to);
  if (o.status) q = q.in("status", o.status);
  const { data } = await q.order("spent_on", { ascending: false }).order("created_at", { ascending: false }).limit(1000);
  return (data ?? []).map(numExp);
}

export async function expenseIn(db: Db, schoolId: string, id: string): Promise<ExpenseRow | null> {
  const { data } = await db.from("expenses").select(EXP_COLS).eq("id", id).eq("school_id", schoolId).maybeSingle();
  return data ? numExp(data) : null;
}

export async function createExpense(db: Db, o: {
  schoolId: string; actor: string; staffId: string | null; spentOn: string; category: string; amount: number; description: string; receipt: File | null;
}): Promise<Result<{ id: string }>> {
  let path: string | null = null, name: string | null = null;
  if (o.receipt && o.receipt.size > 0) {
    const ext = receiptExt(o.receipt.type);
    if (!ext) return { ok: false, error: "The receipt must be a photo (JPG, PNG, WebP) or a PDF." };
    if (o.receipt.size > MAX_RECEIPT_BYTES) return { ok: false, error: "The receipt can be up to 5 MB." };
    const bytes = new Uint8Array(await o.receipt.arrayBuffer());
    if (!receiptLooksRight(o.receipt.type, bytes.subarray(0, 12))) return { ok: false, error: "That file doesn't look like a photo or a PDF." };
    path = `${o.schoolId}/${randomUUID()}.${ext}`;
    name = o.receipt.name.replace(/[^\w.\- ]+/g, "").slice(0, 120) || `receipt.${ext}`;
    const { error } = await db.storage.from(RECEIPT_BUCKET).upload(path, bytes, { contentType: o.receipt.type, upsert: false });
    if (error) { console.error("receipt upload", error.message); return { ok: false, error: "Couldn't upload the receipt. Try again." }; }
  }
  const { data, error } = await db.from("expenses").insert({
    school_id: o.schoolId, requested_by: o.actor, staff_id: o.staffId, spent_on: o.spentOn, category: o.category, amount_kobo: o.amount, description: o.description,
    receipt_path: path, receipt_name: name,
  }).select("id").single();
  if (error || !data) {
    if (path) await db.storage.from(RECEIPT_BUCKET).remove([path]);
    console.error("expense insert", error?.code);
    return { ok: false, error: "Couldn't save the request. Try again." };
  }
  return { ok: true, id: data.id };
}

export async function decideExpense(db: Db, o: { expense: ExpenseRow; actor: string; approve: boolean; note: string | null }): Promise<Result> {
  if (o.expense.status !== "pending") return { ok: false, error: "This request has already been decided." };
  const { data, error } = await db.from("expenses").update({
    status: o.approve ? "approved" : "rejected", decided_by: o.actor, decided_at: new Date().toISOString(), decision_note: o.note,
  }).eq("id", o.expense.id).eq("status", "pending").select("id").maybeSingle();
  if (error || !data) return { ok: false, error: error?.message?.includes("not_approver") ? "This amount needs the Director's approval." : "Couldn't save. Refresh and try again." };
  return { ok: true };
}

export async function payExpense(db: Db, o: { expense: ExpenseRow; actor: string; method: "cash" | "transfer" | "other" }): Promise<Result> {
  if (o.expense.status !== "approved") return { ok: false, error: "Only an approved request can be marked paid." };
  const { data, error } = await db.from("expenses").update({ status: "paid", paid_by: o.actor, paid_at: new Date().toISOString(), paid_method: o.method })
    .eq("id", o.expense.id).eq("status", "approved").select("id").maybeSingle();
  if (error || !data) return { ok: false, error: "Couldn't save. Refresh and try again." };
  return { ok: true };
}

export async function withdrawExpense(db: Db, o: { expense: ExpenseRow }): Promise<Result> {
  if (o.expense.status !== "pending") return { ok: false, error: "Only a waiting request can be withdrawn." };
  const { data, error } = await db.from("expenses").update({ status: "cancelled" }).eq("id", o.expense.id).eq("status", "pending").select("id").maybeSingle();
  if (error || !data) return { ok: false, error: "Couldn't withdraw it. Refresh and try again." };
  return { ok: true };
}

/** A link to open a receipt, for 5 minutes. */
export async function receiptLink(db: Db, schoolId: string, path: string | null): Promise<string | null> {
  if (!path || !path.startsWith(`${schoolId}/`)) return null;
  const { data } = await db.storage.from(RECEIPT_BUCKET).createSignedUrl(path, 300);
  return data?.signedUrl ?? null;
}
