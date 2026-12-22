/**
 * Wallet top-ups through OPay (server only).
 *
 * startTopup: a pending top-up and an OPay checkout link for the parent.
 * settleTopup: asks OPay how the payment stands (signed; never trusts who called) and, when it's paid in full,
 *   credits the child's wallet through the ledger. The ledger reference is "topup:<reference>", so however many
 *   times OPay calls back, or the parent reloads the page, the money is credited once. Then the receipt is queued.
 * sweepTopups: catches payments whose callback never came, and expires abandoned links.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { PAUSED_MONEY, isSuspended } from "@/lib/suspension";
import { schoolHas } from "@/lib/plans";
import { SITE_URL } from "@/lib/site";
import { createCashier, opayConfig, opayPaid, queryCashier, type OpayConfig } from "@/lib/opay";
import { ensureWallet, post, transfer } from "@/lib/wallet";
import { formatKobo } from "@/lib/money";
import { processOutbox } from "@/lib/alerts";
import {
  DEFAULT_MAX_TOPUP_KOBO, DEFAULT_MIN_TOPUP_KOBO, TOPUP_EXPIRE_MS, TOPUP_REF, newTopupReference, receiptText,
  topupAmountProblem, topupLedgerReference, type TopupLimits,
} from "@/lib/topups";

type Db = SupabaseClient;
export type TopupStatus = "pending" | "paid" | "failed" | "cancelled" | "expired" | "unapplied" | "unknown";

export type TopupDeps = {
  config?: () => OpayConfig | null;
  create?: typeof createCashier;
  query?: typeof queryCashier;
  /** Send the receipt straight away (the 2-minute cron would otherwise). Off in tests. */
  sendNow?: boolean;
};

export async function topupLimits(db: Db, schoolId: string): Promise<TopupLimits> {
  const { data } = await db.from("wallet_settings").select("min_topup_kobo, max_topup_kobo").eq("school_id", schoolId).maybeSingle();
  return { minKobo: Number(data?.min_topup_kobo ?? DEFAULT_MIN_TOPUP_KOBO), maxKobo: Number(data?.max_topup_kobo ?? DEFAULT_MAX_TOPUP_KOBO) };
}

/** The school's tuck-shop defaults: a child's daily limit (unless the parent sets one) and the offline limit. */
export const DEFAULT_DAILY_LIMIT_KOBO = 200_000;
export const DEFAULT_OFFLINE_LIMIT_KOBO = 50_000;
export async function spendingDefaults(db: Db, schoolId: string): Promise<{ dailyKobo: number; offlineKobo: number; refundMinutes: number; settlementWeekday: number }> {
  const { data } = await db.from("wallet_settings").select("default_daily_limit_kobo, offline_limit_kobo, refund_window_minutes, settlement_weekday").eq("school_id", schoolId).maybeSingle();
  return {
    dailyKobo: Number(data?.default_daily_limit_kobo ?? DEFAULT_DAILY_LIMIT_KOBO), offlineKobo: Number(data?.offline_limit_kobo ?? DEFAULT_OFFLINE_LIMIT_KOBO),
    refundMinutes: Number(data?.refund_window_minutes ?? 60), settlementWeekday: Number(data?.settlement_weekday ?? 5),
  };
}

/** Each child's wallet balance (kobo), and whether the card is frozen. Children without a wallet yet have ₦0. */
export async function walletBalances(db: Db, studentIds: string[]): Promise<Map<string, { balanceKobo: number; frozen: boolean }>> {
  if (!studentIds.length) return new Map();
  const { data } = await db.from("wallets").select("student_id, balance_kobo, held_kobo, status").eq("kind", "student").in("student_id", studentIds);
  return new Map((data ?? []).map((w) => [w.student_id as string, { balanceKobo: Number(w.balance_kobo) - Number(w.held_kobo), frozen: w.status === "frozen" }]));
}

export type StartResult = { ok: true; url: string; reference: string } | { ok: false; error: string };

/** A pending top-up for one child and the OPay link to pay it. */
export async function startTopup(db: Db, o: {
  schoolId: string; studentId: string; first: string; guardianId: string | null; payerName: string | null; phone: string;
  amountKobo: number; source?: "whatsapp" | "portal";
}, deps: TopupDeps = {}): Promise<StartResult> {
  const cfg = (deps.config ?? opayConfig)();
  if (!cfg) return { ok: false, error: "Wallet top-ups aren't switched on yet. Please check with the school." };
  if (!(await schoolHas(db, o.schoolId, "wallet"))) return { ok: false, error: "The wallet isn't available at this school." };
  if (await isSuspended(db, o.schoolId)) return { ok: false, error: PAUSED_MONEY };
  const problem = topupAmountProblem(o.amountKobo, await topupLimits(db, o.schoolId));
  if (problem) return { ok: false, error: problem };

  const walletId = await ensureWallet(o.schoolId, "student", { studentId: o.studentId }, db);
  const { data: w } = await db.from("wallets").select("status").eq("id", walletId).single();
  if (w?.status === "closed") return { ok: false, error: `${o.first}'s wallet is closed. Please contact the school.` };

  const reference = newTopupReference();
  const { data: row, error } = await db.from("topups").insert({
    school_id: o.schoolId, student_id: o.studentId, guardian_id: o.guardianId, reference, amount_kobo: o.amountKobo, source: o.source ?? "whatsapp",
  }).select("id").single();
  if (error || !row) {
    console.error("topup insert", error);
    return { ok: false, error: "Sorry, I couldn't start the top-up just now. Please try again in a minute." };
  }
  const back = `${SITE_URL}/topup/${reference}`;
  const r = await (deps.create ?? createCashier)(cfg, {
    reference, amountNaira: o.amountKobo / 100, returnUrl: back, cancelUrl: back, callbackUrl: `${SITE_URL}/api/opay/callback`,
    description: `TapIn wallet top-up for ${o.first}`,
    user: { id: o.guardianId ?? o.studentId, name: o.payerName ?? "TapIn parent", phone: o.phone },
  });
  if (!r.ok) {
    await db.from("topups").update({ status: "failed", provider_status: { error: r.error.slice(0, 200) } }).eq("id", row.id);
    return { ok: false, error: "Sorry, OPay didn't answer just now. Please try again in a few minutes." };
  }
  if (r.orderNo) await db.from("topups").update({ provider_order: r.orderNo.slice(0, 100) }).eq("id", row.id);
  return { ok: true, url: r.url, reference };
}

type TopupRow = {
  id: string; school_id: string; student_id: string; guardian_id: string | null; reference: string; amount_kobo: number; status: string;
  students: { first_name: string; last_name: string } | null; schools: { name: string } | null;
};

/** How a top-up stands, after asking OPay if it's still pending. Credits the wallet once when paid. */
export async function settleTopup(db: Db, reference: string, deps: TopupDeps = {}): Promise<{ status: TopupStatus }> {
  if (!TOPUP_REF.test(reference)) return { status: "unknown" };
  const { data } = await db.from("topups")
    .select("id, school_id, student_id, guardian_id, reference, amount_kobo, status, students(first_name, last_name), schools(name)")
    .eq("reference", reference).maybeSingle();
  const t = data as unknown as TopupRow | null;
  if (!t) return { status: "unknown" };
  if (t.status !== "pending") return { status: t.status as TopupStatus };
  const cfg = (deps.config ?? opayConfig)();
  if (!cfg) return { status: "pending" };

  const s = await (deps.query ?? queryCashier)(cfg, reference);
  const now = new Date().toISOString();
  const seen = s ? { status: s.status, amount_naira: s.amountNaira, currency: s.currency, order: s.orderNo } : null;
  const amountKobo = Number(t.amount_kobo);

  if (opayPaid(s, reference, amountKobo / 100)) {
    const [clearing, wallet] = await Promise.all([
      ensureWallet(t.school_id, "clearing", {}, db),
      ensureWallet(t.school_id, "student", { studentId: t.student_id }, db),
    ]);
    const child = t.students ? `${t.students.first_name} ${t.students.last_name}` : "your child";
    const posted = await post({
      school: t.school_id, reference: topupLedgerReference(reference), kind: "topup", lines: transfer(clearing, wallet, amountKobo),
      description: `Top-up for ${child}`.slice(0, 300), meta: { topup_id: t.id, opay_order: s!.orderNo },
    }, db);
    if (!posted.ok) {
      // OPay has the money but the wallet won't take it (closed): flag it for the school to refund.
      const { data: moved } = await db.from("topups").update({ status: "unapplied", checked_at: now, provider_status: seen, provider_order: s!.orderNo })
        .eq("id", t.id).eq("status", "pending").select("id");
      if (moved?.length) {
        await db.from("notifications").insert({
          school_id: t.school_id, kind: "wallet", dedupe_key: `topup-unapplied:${reference}`,
          message: `A parent paid ${formatKobo(amountKobo)} into ${child}'s wallet, but the wallet is closed. Please refund them (OPay reference ${reference}).`,
        }).then(({ error }) => error && error.code !== "23505" && console.error("topup notice", error));
      }
      return { status: "unapplied" };
    }
    const { data: moved } = await db.from("topups").update({
      status: "paid", paid_at: now, checked_at: now, ledger_transaction_id: posted.transaction_id, provider_order: s!.orderNo, provider_status: seen,
    }).eq("id", t.id).eq("status", "pending").select("id");
    if (moved?.length) {
      await db.from("audit_logs").insert({
        school_id: t.school_id, actor_id: null, action: "wallet.topup", entity: "topups", entity_id: t.id,
        details: { reference, amount_kobo: amountKobo, provider: "opay" },
      }).then(({ error }) => error && console.error("topup audit", error));
      await queueReceipt(db, t, child, wallet, deps.sendNow ?? true);
    }
    return { status: "paid" };
  }
  if (s && (s.status === "FAIL" || s.status === "CLOSE")) {
    const status = s.status === "FAIL" ? "failed" : "cancelled";
    await db.from("topups").update({ status, checked_at: now, provider_status: seen }).eq("id", t.id).eq("status", "pending");
    return { status };
  }
  await db.from("topups").update({ checked_at: now }).eq("id", t.id).eq("status", "pending");
  return { status: "pending" };
}

/** The receipt to the parent who paid: logged in sms_logs and sent with the approved "topup" template. */
async function queueReceipt(db: Db, t: TopupRow, child: string, walletId: string, sendNow: boolean) {
  if (!t.guardian_id) return;
  const [{ data: g }, { data: w }] = await Promise.all([
    db.from("guardians").select("phone").eq("id", t.guardian_id).maybeSingle(),
    db.from("wallets").select("balance_kobo, held_kobo").eq("id", walletId).single(),
  ]);
  if (!g?.phone) return;
  const amountKobo = Number(t.amount_kobo);
  const balanceKobo = Number(w?.balance_kobo ?? 0) - Number(w?.held_kobo ?? 0);
  const school = t.schools?.name ?? "school";
  const { error } = await db.from("sms_logs").insert({
    school_id: t.school_id, student_id: t.student_id, guardian_id: t.guardian_id, phone: g.phone, type: "topup",
    message: receiptText({ child, amountKobo, balanceKobo, school }), dedupe_key: `topup:${t.reference}`,
    vars: { "1": child, "2": formatKobo(amountKobo), "3": formatKobo(balanceKobo), "4": school },
  });
  if (error && error.code !== "23505") console.error("topup receipt", error);
  if (sendNow && !error) await processOutbox(db, { schoolId: t.school_id, limit: 10 }).catch((e) => console.error("topup receipt send", e));
}

/**
 * Every 2 minutes: pending top-ups are checked with OPay (a callback can be lost), and links nobody paid are
 * expired after a final check.
 */
export async function sweepTopups(db: Db, deps: TopupDeps = {}, now = new Date()): Promise<{ checked: number; paid: number; expired: number }> {
  const out = { checked: 0, paid: 0, expired: 0 };
  if (!(deps.config ?? opayConfig)()) return out;
  const { data } = await db.from("topups").select("reference, created_at").eq("status", "pending")
    .lt("created_at", new Date(now.getTime() - 60_000).toISOString())
    .order("checked_at", { ascending: true, nullsFirst: true }).limit(20); // least recently checked first
  for (const t of data ?? []) {
    const r = await settleTopup(db, t.reference as string, { ...deps, sendNow: deps.sendNow ?? false });
    out.checked++;
    if (r.status === "paid") out.paid++;
    else if (r.status === "pending" && now.getTime() - new Date(t.created_at as string).getTime() > TOPUP_EXPIRE_MS) {
      await db.from("topups").update({ status: "expired" }).eq("reference", t.reference).eq("status", "pending");
      out.expired++;
    }
  }
  return out;
}
