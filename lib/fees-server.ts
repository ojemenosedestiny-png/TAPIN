/**
 * School fees online (9b), server only.
 *
 * startFeePayment: a pending fee payment and an Flutterwave checkout link, for any amount up to what's owed.
 * settleFeePayment: asks Flutterwave how the payment stands (signed; never trusts who called) and, when it's paid in full,
 *   moves the money from the school's clearing wallet to its school_fees wallet through the ledger. The ledger
 *   reference is "fee:<reference>", so however often Flutterwave calls back, the payment counts once. The bill updates
 *   itself (a trigger), and the receipt goes to the child's parents on WhatsApp.
 * sweepFeePayments: catches payments whose callback never came, and expires abandoned links.
 * sendBills / sendFeeReminders: the bill message, and reminders 7 days before the due date, on the day, then weekly.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { PAUSED_MONEY, isSuspended } from "@/lib/suspension";
import { SITE_URL } from "@/lib/site";
import { createCheckout, checkoutConfig, checkoutPaid, queryCheckout, type CheckoutConfig } from "@/lib/flutterwave";
import { ensureWallet, post, transfer } from "@/lib/wallet";
import { formatKobo } from "@/lib/money";
import { processOutbox } from "@/lib/alerts";
import { schoolHas } from "@/lib/plans";
import { localDate } from "@/lib/time";
import { loadFeeRule, paymentFeeKobo, type FeeRule } from "@/lib/payment-fee";
import {
  BILL_CODE, FEE_PAYMENT_EXPIRE_MS, FEE_PAY_REF, billText, billVars, feeAmountProblem, feeLedgerReference, feeReceiptText, feeReceiptVars,
  newFeePaymentReference, owingKobo, payUrl, reminderKind, reminderText,
} from "@/lib/fees";

type Db = SupabaseClient;
export type FeePaymentStatus = "pending" | "paid" | "failed" | "cancelled" | "expired" | "unknown";

export type FeeDeps = {
  config?: () => CheckoutConfig | null;
  create?: typeof createCheckout;
  query?: typeof queryCheckout;
  /** Send the receipt straight away (the 2-minute cron would otherwise). Off in tests. */
  sendNow?: boolean;
  /** The payment fee rule (read from Platform → Billing when left out). */
  fee?: FeeRule;
};

export type PublicBill = {
  id: string; schoolId: string; studentId: string; code: string; status: "open" | "paid" | "cancelled";
  totalKobo: number; paidKobo: number; owingKobo: number;
  first: string; last: string; school: string; term: string; dueOn: string;
  lines: { kind: string; label: string; amountKobo: number }[];
};

type BillRow = {
  id: string; school_id: string; student_id: string; code: string; status: PublicBill["status"]; total_kobo: number; paid_kobo: number;
  students: { first_name: string; last_name: string } | null; schools: { name: string } | null; fee_terms: { name: string; due_on: string } | null;
};
const BILL_SELECT = "id, school_id, student_id, code, status, total_kobo, paid_kobo, students(first_name, last_name), schools(name), fee_terms(name, due_on)";

function toPublic(b: BillRow, lines: PublicBill["lines"] = []): PublicBill {
  return {
    id: b.id, schoolId: b.school_id, studentId: b.student_id, code: b.code, status: b.status,
    totalKobo: Number(b.total_kobo), paidKobo: Number(b.paid_kobo), owingKobo: owingKobo(b),
    first: b.students?.first_name ?? "", last: b.students?.last_name ?? "", school: b.schools?.name ?? "School",
    term: b.fee_terms?.name ?? "", dueOn: b.fee_terms?.due_on ?? "", lines,
  };
}

/** A bill by its pay-link code, with its lines. Null when there's no such bill or the school has no fees feature. */
export async function billByCode(db: Db, code: string): Promise<PublicBill | null> {
  if (!BILL_CODE.test(code)) return null;
  const { data } = await db.from("fee_bills").select(BILL_SELECT).eq("code", code).maybeSingle();
  const b = data as unknown as BillRow | null;
  if (!b || !(await schoolHas(db, b.school_id, "fees"))) return null;
  const { data: lines } = await db.from("fee_bill_lines").select("kind, label, amount_kobo").eq("bill_id", b.id).order("id");
  return toPublic(b, (lines ?? []).map((l) => ({ kind: l.kind as string, label: l.label as string, amountKobo: Number(l.amount_kobo) })));
}

export type StartResult = { ok: true; url: string; reference: string; feeKobo: number } | { ok: false; error: string };

/** A pending online payment on a bill and the Flutterwave link to pay it. */
export async function startFeePayment(db: Db, o: { code: string; amountKobo: number; source?: "link" | "whatsapp"; clientIp?: string }, deps: FeeDeps = {}): Promise<StartResult> {
  const cfg = (deps.config ?? checkoutConfig)();
  if (!cfg) return { ok: false, error: "Online payment isn't switched on yet. Please pay at the school office." };
  const bill = await billByCode(db, o.code);
  if (!bill) return { ok: false, error: "This bill wasn't found. Please check the link with the school." };
  if (bill.status === "cancelled") return { ok: false, error: "This bill was cancelled. Please contact the school office." };
  if (await isSuspended(db, bill.schoolId)) return { ok: false, error: PAUSED_MONEY };
  const problem = feeAmountProblem(o.amountKobo, bill.owingKobo);
  if (problem) return { ok: false, error: problem };

  const feeKobo = paymentFeeKobo(o.amountKobo, deps.fee ?? await loadFeeRule(db));
  const reference = newFeePaymentReference();
  const { data: row, error } = await db.from("fee_payments").insert({
    school_id: bill.schoolId, bill_id: bill.id, student_id: bill.studentId, method: "opay", reference, amount_kobo: o.amountKobo,
    status: "pending", source: o.source ?? "link", ...(feeKobo ? { fee_kobo: feeKobo } : {}),
  }).select("id").single();
  if (error || !row) {
    console.error("fee payment insert", error);
    return { ok: false, error: "Sorry, the payment couldn't be started just now. Please try again in a minute." };
  }
  const back = `${SITE_URL}/pay/${bill.code}?ref=${reference}`;
  const r = await (deps.create ?? createCheckout)(cfg, {
    reference, amountNaira: (o.amountKobo + feeKobo) / 100, returnUrl: back,
    description: `${bill.term} fees for ${bill.first}`, user: { id: bill.studentId, name: `Parent of ${bill.first}` },
  });
  if (!r.ok) {
    await db.from("fee_payments").update({ status: "failed", provider_status: { error: r.error.slice(0, 200) } }).eq("id", row.id);
    return { ok: false, error: "Sorry, the payment page didn't open just now. Please try again in a few minutes." };
  }
  if (r.orderNo) await db.from("fee_payments").update({ provider_order: r.orderNo.slice(0, 100) }).eq("id", row.id);
  return { ok: true, url: r.url, reference, feeKobo };
}

type PaymentRow = {
  id: string; school_id: string; bill_id: string; student_id: string; reference: string; amount_kobo: number; fee_kobo?: number | null; status: string; method: string;
  fee_bills: { code: string; status: string } | null;
};

/** How an online payment stands, after asking Flutterwave if it's still pending. Counts the money once when paid. */
export async function settleFeePayment(db: Db, reference: string, deps: FeeDeps = {}): Promise<{ status: FeePaymentStatus; code?: string }> {
  if (!FEE_PAY_REF.test(reference)) return { status: "unknown" };
  const { data } = await db.from("fee_payments").select("*, fee_bills(code, status)")
    .eq("reference", reference).eq("method", "opay").maybeSingle();
  const p = data as unknown as PaymentRow | null;
  if (!p) return { status: "unknown" };
  const code = p.fee_bills?.code;
  if (p.status !== "pending") return { status: p.status as FeePaymentStatus, code };
  const cfg = (deps.config ?? checkoutConfig)();
  if (!cfg) return { status: "pending", code };

  const s = await (deps.query ?? queryCheckout)(cfg, reference);
  const now = new Date().toISOString();
  const seen = s ? { status: s.status, amount_naira: s.amountNaira, currency: s.currency, order: s.orderNo } : null;
  const amountKobo = Number(p.amount_kobo);

  if (checkoutPaid(s, reference, (amountKobo + Number(p.fee_kobo ?? 0)) / 100)) {
    const [clearing, fees] = await Promise.all([ensureWallet(p.school_id, "clearing", {}, db), ensureWallet(p.school_id, "school_fees", {}, db)]);
    const posted = await post({
      school: p.school_id, reference: feeLedgerReference(reference), kind: "fee_payment", lines: transfer(clearing, fees, amountKobo),
      description: "School fees paid online", meta: { fee_payment_id: p.id, bill_id: p.bill_id, flutterwave_id: s!.orderNo },
    }, db);
    if (!posted.ok) throw new Error(`fee payment ledger: ${posted.reason}`); // a system wallet can't refuse: try again next sweep
    const { data: moved } = await db.from("fee_payments").update({
      status: "paid", paid_at: now, checked_at: now, ledger_transaction_id: posted.transaction_id, provider_order: s!.orderNo, provider_status: seen,
    }).eq("id", p.id).eq("status", "pending").select("id");
    if (moved?.length) {
      await db.from("audit_logs").insert({
        school_id: p.school_id, actor_id: null, action: "fees.paid_online", entity: "fee_payments", entity_id: p.id,
        details: { reference, amount_kobo: amountKobo, provider: "flutterwave" },
      }).then(({ error }) => error && console.error("fee payment audit", error));
      if (p.fee_bills?.status === "cancelled") {
        await db.from("notifications").insert({
          school_id: p.school_id, kind: "fees", dedupe_key: `fee-cancelled-paid:${reference}`,
          message: `A parent paid ${formatKobo(amountKobo)} online on a fee bill that was cancelled. Please refund them or record it elsewhere (payment reference ${reference}).`,
        }).then(({ error }) => error && error.code !== "23505" && console.error("fee notice", error));
      }
      await queueReceipt(db, p, deps.sendNow ?? true);
    }
    return { status: "paid", code };
  }
  await db.from("fee_payments").update({ checked_at: now }).eq("id", p.id).eq("status", "pending");
  return { status: "pending", code };
}

async function guardiansOf(db: Db, studentId: string): Promise<{ id: string; phone: string }[]> {
  const { data } = await db.from("student_guardians").select("guardians(id, phone)").eq("student_id", studentId);
  return (data ?? []).flatMap((l) => {
    const g = l.guardians as unknown as { id: string; phone: string | null } | null;
    return g?.phone ? [{ id: g.id, phone: g.phone }] : [];
  });
}

/** The receipt, to each of the child's parents. */
async function queueReceipt(db: Db, p: PaymentRow, sendNow: boolean) {
  const { data } = await db.from("fee_bills").select(BILL_SELECT).eq("id", p.bill_id).maybeSingle();
  const b = data as unknown as BillRow | null;
  if (!b) return;
  const bill = toPublic(b);
  const msg = { child: bill.first, term: bill.term, school: bill.school, paidKobo: Number(p.amount_kobo), owingKobo: bill.owingKobo, reference: p.reference };
  const rows = (await guardiansOf(db, p.student_id)).map((g) => ({
    school_id: p.school_id, student_id: p.student_id, guardian_id: g.id, phone: g.phone, type: "fee_receipt",
    message: feeReceiptText(msg), vars: feeReceiptVars(msg), dedupe_key: `fee_receipt:${p.reference}:${g.id}`,
  }));
  if (!rows.length) return;
  const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (error) console.error("fee receipt", error);
  else if (sendNow) await processOutbox(db, { schoolId: p.school_id, limit: 10 }).catch((e) => console.error("fee receipt send", e));
}

/** Every 2 minutes: pending online payments are checked with Flutterwave, and links nobody paid are expired. */
export async function sweepFeePayments(db: Db, deps: FeeDeps = {}, now = new Date()): Promise<{ checked: number; paid: number; expired: number }> {
  const out = { checked: 0, paid: 0, expired: 0 };
  if (!(deps.config ?? checkoutConfig)()) return out;
  const { data } = await db.from("fee_payments").select("reference, created_at").eq("status", "pending").eq("method", "opay")
    .lt("created_at", new Date(now.getTime() - 60_000).toISOString())
    .order("checked_at", { ascending: true, nullsFirst: true }).limit(20);
  for (const t of data ?? []) {
    const r = await settleFeePayment(db, t.reference as string, { ...deps, sendNow: deps.sendNow ?? false }).catch((e) => {
      console.error("fee sweep", e);
      return { status: "pending" as const };
    });
    out.checked++;
    if (r.status === "paid") out.paid++;
    else if (r.status === "pending" && now.getTime() - new Date(t.created_at as string).getTime() > FEE_PAYMENT_EXPIRE_MS) {
      await db.from("fee_payments").update({ status: "expired" }).eq("reference", t.reference).eq("status", "pending");
      out.expired++;
    }
  }
  return out;
}

type OpenBill = BillRow & { sent_at: string | null };

function messageRows(bill: PublicBill, guardians: { id: string; phone: string }[], type: "fee_bill" | "fee_reminder", text: string, key: string) {
  const vars = billVars({ child: bill.first, term: bill.term, school: bill.school, owingKobo: bill.owingKobo, dueOn: bill.dueOn, url: payUrl(bill.code) });
  return guardians.map((g) => ({
    school_id: bill.schoolId, student_id: bill.studentId, guardian_id: g.id, phone: g.phone, type, message: text, vars,
    dedupe_key: `${key}:${g.id}`,
  }));
}

/**
 * Sends each open, unsent bill of a term to the child's parents. Bills already sent are skipped, so pressing it again
 * after billing new children only reaches the new ones. Returns how many bills went out.
 */
export async function sendBills(db: Db, o: { schoolId: string; termId: string }): Promise<{ bills: number; messages: number }> {
  const { data } = await db.from("fee_bills").select(`${BILL_SELECT}, sent_at`)
    .eq("school_id", o.schoolId).eq("term_id", o.termId).eq("status", "open").is("sent_at", null).limit(2000);
  let bills = 0, messages = 0;
  for (const raw of (data ?? []) as unknown as OpenBill[]) {
    const bill = toPublic(raw);
    if (bill.owingKobo <= 0) continue;
    const guardians = await guardiansOf(db, bill.studentId);
    const m = { child: bill.first, term: bill.term, school: bill.school, owingKobo: bill.owingKobo, dueOn: bill.dueOn, url: payUrl(bill.code) };
    const rows = messageRows(bill, guardians, "fee_bill", billText(m), `fee_bill:${bill.id}`);
    if (rows.length) {
      const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
      if (error) { console.error("fee bill queue", error); continue; }
    }
    await db.from("fee_bills").update({ sent_at: new Date().toISOString() }).eq("id", bill.id).is("sent_at", null);
    bills++;
    messages += rows.length;
  }
  return { bills, messages };
}

/**
 * Daily: reminders for bills that were sent and still owe, in terms with reminders on, at schools with the fees
 * feature: 7 days before the due date, on the day, then every 7 days after.
 */
export async function sendFeeReminders(db: Db, now = new Date()): Promise<{ schools: number; messages: number }> {
  const out = { schools: 0, messages: 0 };
  const { data: terms } = await db.from("fee_terms").select("id, school_id, due_on, schools(timezone)").eq("reminders", true).not("issued_at", "is", null);
  for (const t of terms ?? []) {
    const tz = (t.schools as unknown as { timezone: string } | null)?.timezone ?? "Africa/Lagos";
    const today = localDate(now, tz);
    const kind = reminderKind(t.due_on as string, today);
    if (!kind || !(await schoolHas(db, t.school_id as string, "fees"))) continue;
    const { data: bills } = await db.from("fee_bills").select(`${BILL_SELECT}, sent_at`)
      .eq("term_id", t.id).eq("status", "open").not("sent_at", "is", null).limit(2000);
    let sent = 0;
    for (const raw of (bills ?? []) as unknown as OpenBill[]) {
      const bill = toPublic(raw);
      if (bill.owingKobo <= 0) continue;
      const m = { child: bill.first, term: bill.term, school: bill.school, owingKobo: bill.owingKobo, dueOn: bill.dueOn, url: payUrl(bill.code) };
      const rows = messageRows(bill, await guardiansOf(db, bill.studentId), "fee_reminder", reminderText(m, kind), `fee_reminder:${bill.id}:${today}`);
      if (!rows.length) continue;
      const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
      if (error) console.error("fee reminder queue", error);
      else sent += rows.length;
    }
    if (sent) out.schools++;
    out.messages += sent;
  }
  return out;
}

/** For the WhatsApp assistant: each child's latest bill at schools with the fees feature. */
export async function latestBills(db: Db, studentIds: string[]): Promise<Map<string, PublicBill>> {
  const out = new Map<string, PublicBill>();
  if (!studentIds.length) return out;
  const { data } = await db.from("fee_bills").select(`${BILL_SELECT}, created_at`).in("student_id", studentIds).neq("status", "cancelled")
    .order("created_at", { ascending: false }).limit(50);
  const on = new Map<string, boolean>();
  for (const raw of (data ?? []) as unknown as BillRow[]) {
    if (out.has(raw.student_id)) continue;
    if (!on.has(raw.school_id)) on.set(raw.school_id, await schoolHas(db, raw.school_id, "fees"));
    if (on.get(raw.school_id)) out.set(raw.student_id, toPublic(raw));
  }
  return out;
}
