import type { Metadata } from "next";
import Link from "next/link";
import { Receipt, Trash2 } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAdminRole } from "@/lib/auth/roles";
import { formatKobo } from "@/lib/money";
import { cn } from "@/lib/utils";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { KpiStrip, type Kpi } from "@/components/dashboard/today-blocks";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { Button } from "@/components/ui/button";
import { AdjustDialog, DiscountDialog, ItemDialog, PaymentDialog, SchoolBankDialog, TermDialog, type TermRow } from "./dialogs";
import { cancelBill, createBills, removeDiscount, removeItem, requestPayout, sendTermBills, voidPayment } from "./actions";
import { BANKS } from "@/lib/bank";
import { payUrl } from "@/lib/fees";

export const metadata: Metadata = { title: "Fees" };

type Bill = {
  id: string; student_id: string; class_id: string | null; total_kobo: number; paid_kobo: number; status: "open" | "paid" | "cancelled"; code: string; sent_at: string | null;
  students: { first_name: string; last_name: string; admission_no: string | null } | null;
};
type Line = { id: number; bill_id: string; kind: string; label: string; amount_kobo: number };
type Payment = { id: string; bill_id: string; method: string; amount_kobo: number; status: string; paid_at: string | null; note: string | null };

const METHOD: Record<string, string> = { cash: "Cash", bank: "Bank transfer", pos: "POS", opay: "Online (OPay)" };
const FILTERS = { all: "All", owing: "Owing", paid: "Paid", cancelled: "Cancelled" } as const;
type Filter = keyof typeof FILTERS;

export default async function FeesPage({ searchParams }: { searchParams: Promise<{ term?: string; show?: string; class?: string }> }) {
  const user = await requireSchoolArea("fees");
  await requireFeature(user.schoolId, "fees");
  const canMoveMoney = isAdminRole(user.role); // the accountant runs fees; the bank account and payouts stay with admins
  const sp = await searchParams;
  const supabase = await createClient();
  const [{ data: termsData }, { data: classes }, { data: discounts }] = await Promise.all([
    supabase.from("fee_terms").select("id, name, due_on, reminders").order("due_on", { ascending: false }).limit(12),
    supabase.from("classes").select("id, name").order("name"),
    supabase.from("fee_discounts").select("student_id, percent, amount_kobo, reason, students(first_name, last_name)"),
  ]);
  const terms = (termsData ?? []) as TermRow[];
  const term = terms.find((t) => t.id === sp.term) ?? terms[0];
  const show: Filter = sp.show && sp.show in FILTERS ? (sp.show as Filter) : "all";
  const classFilter = (classes ?? []).find((c) => c.id === sp.class)?.id ?? null;
  const className = new Map((classes ?? []).map((c) => [c.id, c.name]));
  const href = (o: { term?: string; show?: string; class?: string | null }) => {
    const p = new URLSearchParams();
    const t = o.term ?? term?.id; if (t) p.set("term", t);
    const s = o.show ?? show; if (s !== "all") p.set("show", s);
    const c = o.class === undefined ? classFilter : o.class; if (c) p.set("class", c);
    return `/fees?${p}`;
  };

  if (!term) {
    return (
      <>
        <PageHeader title="Fees" description="Bills, payments and reminders for school fees." />
        <EmptyState icon={<Receipt className="size-6" />} title="No terms yet" body="Start with the term: its name and when fees are due. Then add the fees for each class and create the bills." action={<TermDialog />} />
      </>
    );
  }

  const [{ data: items }, { data: billData }] = await Promise.all([
    supabase.from("fee_items").select("id, class_id, kind, label, amount_kobo").eq("term_id", term.id).order("kind", { ascending: false }).order("created_at"),
    supabase.from("fee_bills").select("id, student_id, class_id, total_kobo, paid_kobo, status, code, sent_at, students(first_name, last_name, admission_no)").eq("term_id", term.id).limit(2000),
  ]);
  const bills = ((billData ?? []) as unknown as Bill[]).sort((a, b) =>
    (className.get(a.class_id ?? "") ?? "~").localeCompare(className.get(b.class_id ?? "") ?? "~") || (a.students?.last_name ?? "").localeCompare(b.students?.last_name ?? ""));
  const owing = (b: Bill) => Math.max(Number(b.total_kobo) - Number(b.paid_kobo), 0);
  const live = bills.filter((b) => b.status !== "cancelled");
  const billed = live.reduce((a, b) => a + Number(b.total_kobo), 0);
  const collected = live.reduce((a, b) => a + Number(b.paid_kobo), 0);
  const outstanding = live.reduce((a, b) => a + owing(b), 0);
  const unsent = live.filter((b) => b.status === "open" && !b.sent_at && owing(b) > 0).length;
  const shown = bills.filter((b) => (classFilter ? b.class_id === classFilter : true) && (
    show === "all" ? b.status !== "cancelled" : show === "owing" ? b.status === "open" : show === "paid" ? b.status === "paid" : b.status === "cancelled"));
  const shownIds = shown.slice(0, 300).map((b) => b.id);
  const [{ data: lineData }, { data: payData }] = shownIds.length
    ? await Promise.all([
      supabase.from("fee_bill_lines").select("id, bill_id, kind, label, amount_kobo").in("bill_id", shownIds).order("id"),
      supabase.from("fee_payments").select("id, bill_id, method, amount_kobo, status, paid_at, note").in("bill_id", shownIds).in("status", ["paid", "void"]).order("created_at"),
    ])
    : [{ data: [] }, { data: [] }];
  const linesFor = (id: string) => ((lineData ?? []) as Line[]).filter((l) => l.bill_id === id);
  const paysFor = (id: string) => ((payData ?? []) as Payment[]).filter((p) => p.bill_id === id);
  const discountFor = new Map((discounts ?? []).map((d) => [d.student_id as string, d]));
  const due = new Date(`${term.due_on}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const when = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: "Africa/Lagos" });

  const kpis: Kpi[] = [
    { label: "Collected", value: billed ? Math.round((collected / billed) * 100) : 0, suffix: "%", lead: true, caption: `${formatKobo(collected)} of ${formatKobo(billed)}` },
    { label: "Children owing", value: live.filter((b) => b.status === "open").length, of: live.length, tone: outstanding ? "warn" : undefined, caption: `${formatKobo(outstanding)} outstanding` },
    { label: "Paid in full", value: live.filter((b) => b.status === "paid").length, of: live.length, caption: `Due ${due}` },
  ];
  const [{ data: feeWallet }, { data: bank }, { data: payouts }, { data: settings }] = await Promise.all([
    supabase.from("wallets").select("balance_kobo, held_kobo").eq("kind", "school_fees").eq("school_id", user.schoolId).maybeSingle(),
    // Only the safe columns (never the encrypted number), so the accountant sees where payouts go too.
    createAdminClient().from("bank_accounts").select("bank_name, account_name, account_last4").eq("owner", "school").eq("school_id", user.schoolId).eq("status", "active").maybeSingle(),
    supabase.from("payouts").select("id, net_kobo, fee_kobo, status, created_at, paid_at, provider_reference, note").eq("kind", "school_fees").eq("school_id", user.schoolId).order("created_at", { ascending: false }).limit(5),
    supabase.from("wallet_settings").select("fees_tapin_bps").eq("school_id", user.schoolId).maybeSingle(),
  ]);
  const available = Math.max(Number(feeWallet?.balance_kobo ?? 0) - Number(feeWallet?.held_kobo ?? 0), 0);
  const feeBps = Number(settings?.fees_tapin_bps ?? 0);
  const openPayout = (payouts ?? []).find((p) => p.status === "approved" || p.status === "pending_approval");
  const PAYOUT_STATUS: Record<string, [Parameters<typeof StatusPill>[0]["tone"], string]> = {
    approved: ["amber", "On its way"], pending_approval: ["amber", "On its way"], paid: ["green", "Paid"], failed: ["red", "Failed"], cancelled: ["slate", "Cancelled"],
  };
  const byClass = [{ id: null as string | null, name: "Every class" }, ...(classes ?? [])]
    .map((c) => ({ ...c, items: (items ?? []).filter((i) => i.class_id === c.id) })).filter((c) => c.items.length);

  return (
    <>
      <PageHeader title="Fees" description="Bills, payments and reminders for school fees.">
        <TermDialog />
      </PageHeader>

      <nav aria-label="Terms" className="mb-5 flex flex-wrap items-center gap-2">
        {terms.map((t) => (
          <Link key={t.id} href={href({ term: t.id, show: "all", class: null })} aria-current={t.id === term.id ? "page" : undefined}
            className={cn("rounded-full px-3 py-1.5 text-sm ring-1 ring-inset", t.id === term.id ? "bg-brand-light text-brand-dark ring-brand/30" : "bg-card text-muted-foreground ring-border hover:text-ink")}>
            {t.name}
          </Link>
        ))}
        <TermDialog existing={term} />
      </nav>

      {bills.length > 0 && <KpiStrip items={kpis} />}

      <section aria-labelledby="fees-items" className="mt-6 surface rounded-xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="fees-items" className="text-base font-semibold text-ink">Fees for {term.name}</h2>
            <p className="text-sm text-muted-foreground">Due {due}. {term.reminders ? "Parents with fees outstanding are reminded." : "Reminders are off."}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ItemDialog termId={term.id} classes={classes ?? []} />
            {(items ?? []).length > 0 && (
              <ConfirmAction action={createBills} fields={{ term_id: term.id }} destructive={false}
                trigger={<Button>Create bills</Button>} title={`Create bills for ${term.name}?`} confirmLabel="Create bills"
                description="Every active child without a bill for this term gets one, with their class's fees and any discount. Run it again later for children who join." />
            )}
          </div>
        </div>
        {byClass.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">No fees yet. Add tuition for each class, and any extras.</p>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {byClass.map((c) => (
              <div key={c.id ?? "all"} className="rounded-lg border border-border p-3">
                <p className="text-sm font-medium text-ink">{c.name}</p>
                <ul className="mt-1 text-sm">
                  {c.items.map((i) => (
                    <li key={i.id} className="flex items-center justify-between gap-2 py-0.5">
                      <span className="min-w-0 truncate text-ink">{i.label}{i.kind === "extra" && <span className="text-muted-foreground"> · extra</span>}</span>
                      <span className="flex items-center gap-1 tabular-nums text-ink">
                        {formatKobo(Number(i.amount_kobo))}
                        <ConfirmAction action={removeItem} fields={{ id: i.id }} title={`Remove ${i.label}?`} confirmLabel="Remove"
                          description="Bills already created keep this fee. New bills won't include it."
                          trigger={<Button variant="ghost" size="sm" aria-label={`Remove ${i.label} for ${c.name}`}><Trash2 className="size-3.5" /></Button>} />
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="bills" className="mt-6 overflow-hidden surface rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-2 pt-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="bills" className="text-base font-semibold text-ink">Bills</h2>
            {unsent > 0 && (
              <ConfirmAction action={sendTermBills} fields={{ term_id: term.id }} destructive={false}
                trigger={<Button size="sm">Send {unsent} bill{unsent === 1 ? "" : "s"} to parents</Button>} title={`Send ${unsent} bill${unsent === 1 ? "" : "s"} on WhatsApp?`} confirmLabel="Send bills"
                description={`Each child's parents get the amount owing, the due date and a link to pay any amount online.${term.reminders ? " Bills that are sent and still owing get reminders 7 days before the due date, on the day, then weekly." : ""}`} />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {(Object.keys(FILTERS) as Filter[]).map((f) => (
              <Link key={f} href={href({ show: f })} aria-current={f === show ? "page" : undefined}
                className={cn("rounded-full px-2.5 py-1 ring-1 ring-inset", f === show ? "bg-brand-light text-brand-dark ring-brand/30" : "text-muted-foreground ring-border hover:text-ink")}>{FILTERS[f]}</Link>
            ))}
            <span aria-hidden className="mx-1 h-4 w-px bg-border" />
            <Link href={href({ class: null })} className={cn("rounded-full px-2.5 py-1 ring-1 ring-inset", !classFilter ? "bg-brand-light text-brand-dark ring-brand/30" : "text-muted-foreground ring-border hover:text-ink")}>All classes</Link>
            {(classes ?? []).map((c) => (
              <Link key={c.id} href={href({ class: c.id })} className={cn("rounded-full px-2.5 py-1 ring-1 ring-inset", classFilter === c.id ? "bg-brand-light text-brand-dark ring-brand/30" : "text-muted-foreground ring-border hover:text-ink")}>{c.name}</Link>
            ))}
          </div>
        </div>
        {bills.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted-foreground">No bills yet. Add the fees above, then press Create bills.</p>
        ) : shown.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted-foreground">No bills match.</p>
        ) : (
          <ul className="divide-y divide-border border-t border-border">
            {shown.slice(0, 300).map((b) => {
              const child = b.students ? `${b.students.first_name} ${b.students.last_name}` : "A student";
              const left = owing(b);
              const disc = discountFor.get(b.student_id);
              return (
                <li key={b.id} className="px-5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{child} <span className="font-normal text-muted-foreground">· {className.get(b.class_id ?? "") ?? "No class"}</span></p>
                      <p className="text-sm tabular-nums text-muted-foreground">
                        {formatKobo(Number(b.total_kobo))} billed · {formatKobo(Number(b.paid_kobo))} paid{left > 0 && b.status !== "cancelled" ? <> · <span className="font-medium text-ink">{formatKobo(left)} owing</span></> : null}
                        {disc && <> · discount {disc.percent ? `${disc.percent}%` : formatKobo(Number(disc.amount_kobo))} ({disc.reason as string})</>}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill tone={b.status === "paid" ? "green" : b.status === "cancelled" ? "slate" : Number(b.paid_kobo) > 0 ? "amber" : "red"}>
                        {b.status === "paid" ? "Paid" : b.status === "cancelled" ? "Cancelled" : Number(b.paid_kobo) > 0 ? "Part paid" : "Unpaid"}
                      </StatusPill>
                      {b.status !== "cancelled" && left > 0 && <PaymentDialog billId={b.id} child={child} outstanding={formatKobo(left)} />}
                      {b.status !== "cancelled" && <AdjustDialog billId={b.id} child={child} />}
                      <DiscountDialog studentId={b.student_id} child={child}
                        current={disc ? { percent: disc.percent as number | null, amount: disc.amount_kobo ? String(Number(disc.amount_kobo) / 100) : null, reason: disc.reason as string } : undefined} />
                      {disc && <ConfirmAction action={removeDiscount} fields={{ student_id: b.student_id }} title={`Remove ${child}'s discount?`} confirmLabel="Remove"
                        description="Bills already created keep it. New bills won't have it." trigger={<Button variant="ghost" size="sm">No discount</Button>} />}
                      {b.status !== "cancelled" && Number(b.paid_kobo) === 0 && (
                        <ConfirmAction action={cancelBill} fields={{ id: b.id }} title={`Cancel ${child}'s bill?`} confirmLabel="Cancel bill"
                          description="For a child who has left. The bill stops counting and no reminders are sent." trigger={<Button variant="ghost" size="sm">Cancel</Button>} />
                      )}
                    </div>
                  </div>
                  <details className="mt-1 text-sm">
                    <summary className="cursor-pointer text-muted-foreground hover:text-ink">Details</summary>
                    <div className="mt-2 grid grid-cols-1 gap-4 md:grid-cols-2">
                      <table className="w-full">
                        <caption className="sr-only">Bill lines</caption>
                        <tbody>
                          {linesFor(b.id).map((l) => (
                            <tr key={l.id}><td className="py-0.5 text-ink">{l.label}</td><td className="py-0.5 text-right tabular-nums text-ink">{Number(l.amount_kobo) < 0 ? `−${formatKobo(-Number(l.amount_kobo))}` : formatKobo(Number(l.amount_kobo))}</td></tr>
                          ))}
                          <tr className="border-t border-border font-medium"><td className="pt-1 text-ink">Total</td><td className="pt-1 text-right tabular-nums text-ink">{formatKobo(Number(b.total_kobo))}</td></tr>
                        </tbody>
                      </table>
                      <div>
                        <p className="text-muted-foreground">
                          {b.sent_at ? `Sent to parents ${when(b.sent_at)}.` : "Not sent to parents yet."}{" "}
                          {b.status !== "cancelled" && <a href={payUrl(b.code)} target="_blank" rel="noreferrer" className="text-brand underline-offset-2 hover:underline">Pay link</a>}
                        </p>
                        <p className="mt-2 font-medium text-ink">Payments</p>
                        {paysFor(b.id).length === 0 ? <p className="text-muted-foreground">None yet.</p> : (
                          <ul>
                            {paysFor(b.id).map((p) => (
                              <li key={p.id} className={cn("flex items-center justify-between gap-2 py-0.5", p.status === "void" && "text-muted-foreground line-through")}>
                                <span>{p.paid_at ? when(p.paid_at) : ""} · {METHOD[p.method] ?? p.method}{p.note ? ` · ${p.note}` : ""}</span>
                                <span className="flex items-center gap-1 tabular-nums">
                                  {formatKobo(Number(p.amount_kobo))}
                                  {p.status === "paid" && p.method !== "opay" && (
                                    <ConfirmAction action={voidPayment} fields={{ id: p.id }} title="Undo this payment?" confirmLabel="Undo payment"
                                      description="For a payment recorded by mistake. The amount goes back to owing." trigger={<Button variant="ghost" size="sm">Undo</Button>} />
                                  )}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
        {shown.length > 300 && <p className="border-t border-border px-5 py-3 text-sm text-muted-foreground">Showing the first 300. Choose a class to see the rest.</p>}
      </section>

      <section aria-labelledby="fees-payouts" className="mt-6 surface rounded-xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="fees-payouts" className="text-base font-semibold text-ink">Fees paid online</h2>
            <p className="text-sm text-muted-foreground">
              Held by TapIn until you request a payout to the school&apos;s bank account.{feeBps > 0 ? ` TapIn's fee is ${feeBps / 100}% of each payout.` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canMoveMoney && <SchoolBankDialog banks={BANKS} current={bank ?? null} />}
            {canMoveMoney && bank && available > 0 && !openPayout && (
              <ConfirmAction action={requestPayout} fields={{}} destructive={false}
                trigger={<Button size="sm">Request payout</Button>} title={`Pay out ${formatKobo(available - Math.floor((available * feeBps) / 10000))}?`} confirmLabel="Request payout"
                description={`TapIn sends it to ${bank.bank_name} ****${bank.account_last4} (${bank.account_name})${feeBps > 0 ? `, after its ${feeBps / 100}% fee of ${formatKobo(Math.floor((available * feeBps) / 10000))}` : ""}. You'll see a notice here when it's sent.`} />
            )}
          </div>
        </div>
        <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Ready to pay out</dt><dd className="text-xl font-semibold tabular-nums text-ink">{formatKobo(available)}</dd></div>
          <div><dt className="text-muted-foreground">Bank account</dt><dd className="mt-1 text-ink">{bank ? `${bank.bank_name} ****${bank.account_last4} · ${bank.account_name}` : "Not added yet"}</dd></div>
        </dl>
        {(payouts ?? []).length > 0 && (
          <ul className="mt-4 divide-y divide-border border-t border-border text-sm">
            {(payouts ?? []).map((p) => {
              const [tone, label] = PAYOUT_STATUS[p.status as string] ?? ["slate", p.status as string];
              return (
                <li key={p.id as string} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="tabular-nums text-ink">{formatKobo(Number(p.net_kobo))}{Number(p.fee_kobo) > 0 && <span className="text-muted-foreground"> (TapIn fee {formatKobo(Number(p.fee_kobo))})</span>}</span>
                  <span className="flex items-center gap-2 text-muted-foreground">
                    {p.status === "paid" && p.paid_at ? `${when(p.paid_at as string)} · ref ${p.provider_reference}` : p.status === "failed" && p.note ? p.note : `Requested ${when(p.created_at as string)}`}
                    <StatusPill tone={tone}>{label}</StatusPill>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
