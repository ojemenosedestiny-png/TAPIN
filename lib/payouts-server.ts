/**
 * Payouts, withdrawals, refunds and reconciliation (server only). Money moves only inside the database
 * functions; this file calls them, then queues the messages that follow.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { encryptAccount, last4 } from "@/lib/bank";
import { formatKobo } from "@/lib/money";
import { localDate } from "@/lib/time";
import { schoolHas } from "@/lib/plans";
import { messagingApi, sendWhatsAppTemplate, sendSms, termiiConfig, whatsappTemplateFor } from "@/lib/termii";
import {
  reconcileText, refundText, settlementDue, statementCsv, vendorPaidText, walletNoticeText, weekdayOf, withdrawalPaidText,
  type StatementRow,
} from "@/lib/payouts";

type Db = SupabaseClient;
type Rpc = { ok: boolean; reason?: string; [k: string]: unknown };

async function rpc(db: Db, fn: string, args: Record<string, unknown>): Promise<Rpc> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as Rpc;
}

/** Who a bank account belongs to: a vendor, a parent, the school itself (fee payouts) or a staff member (salaries). */
export type BankOwner = "vendor" | "guardian" | "school" | "staff";

/** The active bank account of a vendor, a parent, the school or a staff member. */
function ownerFilter(owner: BankOwner, ownerId: string): { col: string; id: string } {
  return owner === "vendor" ? { col: "vendor_id", id: ownerId } : owner === "guardian" ? { col: "guardian_id", id: ownerId } : owner === "staff" ? { col: "staff_id", id: ownerId } : { col: "school_id", id: ownerId };
}
function activeAccount(db: Db, owner: BankOwner, ownerId: string) {
  const f = ownerFilter(owner, ownerId);
  return db.from("bank_accounts").select("id").eq("owner", owner).eq(f.col, f.id).eq("status", "active").maybeSingle();
}

/** Replace the vendor's, parent's, school's or staff member's bank account (the old one is kept, marked removed). */
export async function saveBankAccount(db: Db, a: {
  schoolId: string; owner: BankOwner; vendorId?: string; guardianId?: string; staffId?: string;
  bankCode: string; bankName: string; accountNumber: string; accountName: string; addedBy?: string | null;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const ownerId = a.owner === "vendor" ? a.vendorId : a.owner === "guardian" ? a.guardianId : a.owner === "staff" ? a.staffId : a.schoolId;
  if (!ownerId) return { ok: false, error: "Missing owner." };
  const { col: ownerCol } = ownerFilter(a.owner, ownerId);
  // An open payout is paid to the account it was made with; don't swap the account under it.
  const { data: current } = await activeAccount(db, a.owner, ownerId);
  const { data: open } = current
    ? await db.from("payouts").select("id").eq("bank_account_id", current.id).in("status", ["pending_approval", "approved"]).limit(1)
    : { data: [] };
  if (open?.length) return { ok: false, error: "A payout to the current account is still waiting. Change the account after it's paid or cancelled." };
  const now = new Date().toISOString();
  const { error: e1 } = await db.from("bank_accounts").update({ status: "removed", removed_at: now }).eq("owner", a.owner).eq(ownerCol, ownerId).eq("status", "active");
  if (e1) return { ok: false, error: "Could not save the bank account." };
  const { data, error } = await db.from("bank_accounts").insert({
    school_id: a.schoolId, owner: a.owner, ...(a.owner === "school" ? {} : { [ownerCol]: ownerId }), bank_code: a.bankCode, bank_name: a.bankName,
    account_name: a.accountName, account_last4: last4(a.accountNumber), account_number_enc: encryptAccount(a.accountNumber), added_by: a.addedBy ?? null,
  }).select("id").single();
  if (error || !data) {
    console.error("bank account insert", error?.code);
    return { ok: false, error: "Could not save the bank account." };
  }
  return { ok: true, id: data.id as string };
}

/** Remove the account on file; refused while a payout to it is still waiting. */
export async function removeBankAccount(db: Db, owner: BankOwner, ownerId: string): Promise<boolean> {
  const { data: current } = await activeAccount(db, owner, ownerId);
  if (!current) return true;
  const { data: open } = await db.from("payouts").select("id").eq("bank_account_id", current.id).in("status", ["pending_approval", "approved"]).limit(1);
  if (open?.length) return false;
  const { error } = await db.from("bank_accounts").update({ status: "removed", removed_at: new Date().toISOString() }).eq("id", current.id);
  return !error;
}

/**
 * The school asks for its fee money (its own approval): the whole available fee balance, less TapIn's fee, to the
 * school's bank account. TapIn is alerted to send it.
 */
export async function requestFeesPayout(db: Db, schoolId: string, actor: string | null, alert: (text: string) => Promise<boolean> = alertOwner) {
  const r = await rpc(db, "payout_settle_fees", { p_school: schoolId, p_actor: actor });
  if (r.ok) {
    const { data: school } = await db.from("schools").select("name").eq("id", schoolId).maybeSingle();
    await alert(`${school?.name ?? "A school"} asked for a school-fees payout of ${formatKobo(Number(r.net_kobo))} to ${String(r.bank_name)} ****${String(r.account_last4)}. Send it from the Flutterwave account, then mark it paid on the Payouts page.`).catch(() => false);
  }
  return r;
}

export function settleVendor(db: Db, vendorId: string, actor: string | null = null) {
  return rpc(db, "payout_settle_vendor", { p_vendor: vendorId, p_actor: actor });
}

/** A parent's withdrawal request; the school is told there's one to approve. */
export async function requestWithdrawal(db: Db, o: { studentId: string; guardianId: string; amountKobo: number | null; parentName?: string | null }) {
  const r = await rpc(db, "payout_withdraw", { p_student: o.studentId, p_guardian: o.guardianId, p_amount: o.amountKobo });
  if (r.ok) {
    const { data: st } = await db.from("students").select("school_id, first_name, last_name").eq("id", o.studentId).single();
    if (st) {
      await db.from("notifications").insert({
        school_id: st.school_id, kind: "wallet", dedupe_key: `withdraw:${String(r.payout_id)}`,
        message: `${o.parentName ?? "A parent"} asked to withdraw ${formatKobo(Number(r.gross_kobo))} from ${st.first_name} ${st.last_name}'s wallet. Approve or cancel it on the Tuck shop page.`,
      }).then(({ error }) => error && error.code !== "23505" && console.error("withdraw notice", error));
    }
  }
  return r;
}

/** Approve (school), paid / failed (TapIn) or cancel. When paid, the parent or vendor is told. */
export async function decidePayout(db: Db, payoutId: string, action: "approve" | "cancel" | "paid" | "failed", actor: string | null, reference?: string | null, note?: string | null) {
  const r = await rpc(db, "payout_decide", { p_payout: payoutId, p_action: action, p_actor: actor, p_reference: reference ?? null, p_note: note ?? null });
  if (r.ok && action === "paid" && !r.duplicate) await queuePaidMessage(db, payoutId);
  return r;
}

async function queuePaidMessage(db: Db, payoutId: string) {
  const { data: p } = await db.from("payouts")
    .select("id, school_id, kind, student_id, guardian_id, net_kobo, vendors(name, contact_phone), students(first_name, last_name), guardians(phone), bank_accounts(account_last4)")
    .eq("id", payoutId).single();
  if (!p) return;
  const last = (p.bank_accounts as unknown as { account_last4: string } | null)?.account_last4 ?? "";
  const net = Number(p.net_kobo);
  if (p.kind === "school_fees") {
    await db.from("notifications").insert({
      school_id: p.school_id, kind: "fees", dedupe_key: `fees_paid:${p.id}`,
      message: `TapIn sent ${formatKobo(net)} of school fees to your bank account ****${last}. It should arrive shortly.`,
    }).then(({ error }) => error && error.code !== "23505" && console.error("fee payout notice", error));
    return;
  }
  if (p.kind === "withdrawal") {
    const phone = (p.guardians as unknown as { phone: string | null } | null)?.phone;
    const s = p.students as unknown as { first_name: string; last_name: string } | null;
    if (!phone || !s) return;
    const child = `${s.first_name} ${s.last_name}`;
    await db.from("sms_logs").upsert({
      school_id: p.school_id, student_id: p.student_id, guardian_id: p.guardian_id, phone, type: "withdrawal",
      message: withdrawalPaidText({ child, amountKobo: net, last4: last }), dedupe_key: `withdrawal:${p.id}`,
      vars: { "1": child, "2": formatKobo(net), "3": last },
    }, { onConflict: "dedupe_key", ignoreDuplicates: true });
  } else {
    const v = p.vendors as unknown as { name: string; contact_phone: string | null } | null;
    if (!v?.contact_phone) return;
    await db.from("sms_logs").upsert({
      school_id: p.school_id, phone: v.contact_phone, type: "vendor_paid",
      message: vendorPaidText({ vendor: v.name, amountKobo: net, last4: last }), dedupe_key: `vendor_paid:${p.id}`,
      vars: { "1": v.name, "2": formatKobo(net), "3": last },
    }, { onConflict: "dedupe_key", ignoreDuplicates: true });
  }
}

/** Refund a sale (from a till within the window, or by a school admin), and tell the parents. */
export async function refundSale(db: Db, saleId: string, by: { deviceId: string } | { actor: string }) {
  const r = await rpc(db, "pos_refund", { p_sale: saleId, p_device: "deviceId" in by ? by.deviceId : null, p_actor: "actor" in by ? by.actor : null });
  if (r.ok && !r.duplicate && r.student_id) {
    const [{ data: st }, { data: links }] = await Promise.all([
      db.from("students").select("school_id, first_name, last_name").eq("id", r.student_id as string).single(),
      db.from("student_guardians").select("guardians(id, phone)").eq("student_id", r.student_id as string),
    ]);
    const child = st ? `${st.first_name} ${st.last_name}` : "Your child";
    const vendor = String(r.vendor ?? "the tuck shop");
    const rows = (links ?? []).map((l) => l.guardians as unknown as { id: string; phone: string | null } | null)
      .filter((g): g is { id: string; phone: string } => !!g?.phone)
      .map((g) => ({
        school_id: st?.school_id, student_id: r.student_id, guardian_id: g.id, phone: g.phone, type: "refund",
        message: refundText({ child, amountKobo: Number(r.total_kobo), vendor, balanceKobo: Number(r.balance_kobo) }), dedupe_key: `refund:${saleId}:${g.id}`,
        vars: { "1": child, "2": formatKobo(Number(r.total_kobo)), "3": vendor, "4": formatKobo(Number(r.balance_kobo)) },
      }));
    if (rows.length && st) await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
  }
  return r;
}

/**
 * End of term (or after children leave): each parent of a child with money in their wallet is told the balance
 * carries over, or they can reply WITHDRAW. Once per child per day.
 */
export async function queueWalletNotices(db: Db, schoolId: string, now = new Date()): Promise<number> {
  const { data: school } = await db.from("schools").select("name, timezone").eq("id", schoolId).single();
  if (!school) return 0;
  const { data: wallets } = await db.from("wallets").select("student_id, balance_kobo, held_kobo").eq("school_id", schoolId).eq("kind", "student").neq("status", "closed").gt("balance_kobo", 0);
  const kids = (wallets ?? []).filter((w) => Number(w.balance_kobo) - Number(w.held_kobo) > 0);
  if (!kids.length) return 0;
  const ids = kids.map((w) => w.student_id as string);
  const [{ data: students }, { data: links }] = await Promise.all([
    db.from("students").select("id, first_name, last_name").in("id", ids),
    db.from("student_guardians").select("student_id, guardians(id, phone)").in("student_id", ids),
  ]);
  const name = new Map((students ?? []).map((s) => [s.id as string, `${s.first_name} ${s.last_name}`]));
  const day = localDate(now, school.timezone ?? "Africa/Lagos");
  const rows = [];
  for (const l of links ?? []) {
    const g = l.guardians as unknown as { id: string; phone: string | null } | null;
    const w = kids.find((k) => k.student_id === l.student_id);
    const child = name.get(l.student_id as string);
    if (!g?.phone || !w || !child) continue;
    const bal = Number(w.balance_kobo) - Number(w.held_kobo);
    rows.push({
      school_id: schoolId, student_id: l.student_id, guardian_id: g.id, phone: g.phone, type: "wallet_notice",
      message: walletNoticeText({ child, balanceKobo: bal, school: school.name }), dedupe_key: `wallet_notice:${l.student_id}:${g.id}:${day}`,
      vars: { "1": child, "2": formatKobo(bal), "3": school.name },
    });
  }
  if (!rows.length) return 0;
  const { data, error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("id");
  if (error) console.error("wallet notices", error);
  return data?.length ?? 0;
}

/** A vendor's statement for a date range (school time), as CSV. */
export async function vendorStatement(db: Db, vendorId: string, from: string, to: string): Promise<{ name: string; csv: string } | null> {
  const { data: v } = await db.from("vendors").select("name, schools(timezone)").eq("id", vendorId).single();
  if (!v) return null;
  const tz = (v.schools as unknown as { timezone: string } | null)?.timezone ?? "Africa/Lagos";
  const [{ data: sales }, { data: payouts }] = await Promise.all([
    db.from("sales").select("id, total_kobo, status, sold_at, refunded_at, sale_date, sale_items(name, qty)").eq("vendor_id", vendorId)
      .in("status", ["approved", "refunded"]).gte("sale_date", from).lte("sale_date", to).order("sold_at").limit(20_000),
    db.from("payouts").select("id, gross_kobo, fee_kobo, commission_kobo, net_kobo, paid_at, provider_reference").eq("vendor_id", vendorId).eq("status", "paid")
      .gte("paid_at", `${from}T00:00:00+01:00`).lte("paid_at", `${to}T23:59:59+01:00`).order("paid_at"),
  ]);
  const at = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const rows: StatementRow[] = [];
  for (const s of sales ?? []) {
    const items = ((s.sale_items ?? []) as { name: string; qty: number }[]).map((i) => (i.qty > 1 ? `${i.qty} x ${i.name}` : i.name)).join("; ");
    rows.push({ at: at(s.sold_at as string), kind: "sale", detail: items, amountKobo: Number(s.total_kobo) });
    if (s.status === "refunded" && s.refunded_at) rows.push({ at: at(s.refunded_at as string), kind: "refund", detail: items, amountKobo: -Number(s.total_kobo) });
  }
  for (const p of payouts ?? []) {
    const fees = Number(p.fee_kobo) + Number(p.commission_kobo);
    rows.push({ at: at(p.paid_at as string), kind: "payout", detail: `Paid ${formatKobo(Number(p.net_kobo))} to bank (ref ${p.provider_reference}); fees ${formatKobo(fees)}`, amountKobo: -Number(p.gross_kobo) });
  }
  return { name: v.name as string, csv: statementCsv(v.name as string, from, to, rows) };
}

/** The daily job: settlements that are due today (school time). Vendors without a bank account are skipped. */
export async function runDueSettlements(db: Db, now = new Date()): Promise<{ created: number; skipped: number }> {
  const { data: vendors } = await db.from("vendors").select("id, school_id, name, payout_schedule, schools(timezone)").eq("status", "active");
  if (!vendors?.length) return { created: 0, skipped: 0 };
  const schoolIds = [...new Set(vendors.map((v) => v.school_id as string))];
  const { data: settings } = await db.from("wallet_settings").select("school_id, settlement_weekday").in("school_id", schoolIds);
  const weekday = new Map((settings ?? []).map((s) => [s.school_id as string, Number(s.settlement_weekday)]));
  let created = 0, skipped = 0;
  for (const v of vendors) {
    const tz = (v.schools as unknown as { timezone: string } | null)?.timezone ?? "Africa/Lagos";
    if (!settlementDue(v.payout_schedule as "daily" | "weekly", weekday.get(v.school_id as string) ?? 5, weekdayOf(localDate(now, tz)))) continue;
    if (!(await schoolHas(db, v.school_id as string, "wallet"))) continue;
    try {
      const r = await settleVendor(db, v.id as string);
      if (r.ok) {
        created++;
        await db.from("notifications").insert({
          school_id: v.school_id, kind: "wallet", dedupe_key: `settlement:${String(r.payout_id)}`,
          message: `A tuck-shop settlement of ${formatKobo(Number(r.net_kobo))} is waiting for your approval on the Tuck shop page.`,
        }).then(({ error }) => error && error.code !== "23505" && console.error("settlement notice", error));
      } else skipped++;
    } catch (e) {
      console.error("settlement", (e as Error).message);
      skipped++;
    }
  }
  return { created, skipped };
}

/** Sends TapIn's own alert (WhatsApp template "platform_alert" if set up, otherwise SMS) to TAPIN_OWNER_PHONE. */
export async function alertOwner(text: string): Promise<boolean> {
  const phone = process.env.TAPIN_OWNER_PHONE?.trim();
  if (!phone) return false;
  const api = messagingApi();
  const tpl = whatsappTemplateFor("platform_alert");
  if (api && tpl) {
    const r = await sendWhatsAppTemplate(api, phone, tpl, { "1": text.slice(0, 900) });
    if (r.ok) return true;
  }
  const sms = termiiConfig();
  if (!sms) return false;
  return (await sendSms(sms, phone, text.slice(0, 300))).ok;
}

export type ReconcileStatus = "ok" | "mismatch" | "no_balance" | "books_broken";

/**
 * Compare the ledger's pooled money with the Flutterwave balance. A manual check records the balance TapIn typed in;
 * the daily check uses the latest balance entered in the last 24 hours. Anything but OK alerts TapIn.
 */
export async function reconcile(db: Db, o: { source: "manual" | "cron"; opayBalanceKobo?: number | null; enteredBy?: string | null; note?: string | null; alert?: (text: string) => Promise<boolean> }) {
  const [{ data: pool, error: e1 }, { data: audit, error: e2 }] = await Promise.all([db.rpc("ledger_pool"), db.rpc("ledger_audit", { p_school: null })]);
  if (e1 || e2) throw new Error(`reconcile: ${(e1 ?? e2)!.message}`);
  const ledgerPoolKobo = Number(pool);
  const a = audit as { ledger_sum_kobo: number; unbalanced: number; wallet_mismatches: number };
  let balance = o.opayBalanceKobo ?? null;
  if (balance === null && o.source === "cron") {
    const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const { data: last } = await db.from("reconciliations").select("opay_balance_kobo").eq("source", "manual").not("opay_balance_kobo", "is", null)
      .gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle();
    balance = last ? Number(last.opay_balance_kobo) : null;
  }
  const broken = Number(a.ledger_sum_kobo) !== 0 || Number(a.unbalanced) !== 0 || Number(a.wallet_mismatches) !== 0;
  const differenceKobo = balance === null ? null : balance - ledgerPoolKobo;
  const status: ReconcileStatus = broken ? "books_broken" : balance === null ? "no_balance" : differenceKobo === 0 ? "ok" : "mismatch";
  const { error } = await db.from("reconciliations").insert({
    source: o.source, ledger_pool_kobo: ledgerPoolKobo, opay_balance_kobo: balance, difference_kobo: differenceKobo, audit, status,
    entered_by: o.enteredBy ?? null, note: o.note ?? null,
  });
  if (error) console.error("reconciliation insert", error);
  // Nothing in the pool and no balance entered: nothing to check yet, so no alert.
  const quiet = status === "no_balance" && ledgerPoolKobo === 0;
  if (status !== "ok" && !quiet) await (o.alert ?? alertOwner)(reconcileText({ status, ledgerPoolKobo, opayBalanceKobo: balance, differenceKobo })).catch(() => false);
  return { status, ledgerPoolKobo, opayBalanceKobo: balance, differenceKobo, audit: a };
}
