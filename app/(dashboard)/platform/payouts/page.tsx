import type { Metadata } from "next";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { formatKobo } from "@/lib/money";
import { bankStorageReady } from "@/lib/bank";
import { BalanceForm, FeesForm, MarkPayout, RevealAccount } from "./forms";

export const metadata: Metadata = { title: "Payouts" };

const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/**
 * TapIn's payout desk: approved payouts to send from the Flutterwave account (by hand for now),
 * the books check against the Flutterwave balance, and TapIn's fees per school.
 */
export default async function PlatformPayoutsPage() {
  await requireArea("platform");
  const db = createAdminClient();
  const [{ data: approved }, { data: recent }, { data: pool }, { data: audit }, { data: checks }, { data: schools }, { data: walletSchools }] = await Promise.all([
    db.from("payouts").select("id, kind, net_kobo, gross_kobo, fee_kobo, commission_kobo, approved_at, schools(name), vendors(name), students(first_name, last_name), bank_accounts(bank_name, bank_code, account_name, account_last4)")
      .eq("status", "approved").order("approved_at"),
    db.from("payouts").select("id, kind, net_kobo, status, paid_at, updated_at, provider_reference, schools(name), vendors(name), students(first_name, last_name)")
      .in("status", ["paid", "failed"]).order("updated_at", { ascending: false }).limit(15),
    db.rpc("ledger_pool"),
    db.rpc("ledger_audit", { p_school: null }),
    db.from("reconciliations").select("id, created_at, source, ledger_pool_kobo, opay_balance_kobo, difference_kobo, status, note").order("created_at", { ascending: false }).limit(10),
    db.from("schools").select("id, name").order("name"),
    db.from("wallet_settings").select("school_id, tapin_fee_bps, withdrawal_fee_kobo, fees_tapin_bps"),
  ]);
  const a = audit as { ledger_sum_kobo: number; unbalanced: number; wallet_mismatches: number } | null;
  const balanced = a && Number(a.ledger_sum_kobo) === 0 && Number(a.unbalanced) === 0 && Number(a.wallet_mismatches) === 0;
  const feeOf = new Map((walletSchools ?? []).map((w) => [w.school_id as string, w]));
  type P = { id: string; kind: string; net_kobo: number; gross_kobo?: number; fee_kobo?: number; commission_kobo?: number; approved_at?: string; status?: string; paid_at?: string | null; updated_at?: string; provider_reference?: string | null;
    schools: { name: string } | null; vendors: { name: string } | null; students: { first_name: string; last_name: string } | null;
    bank_accounts?: { bank_name: string; bank_code: string; account_name: string; account_last4: string } | null };
  const who = (p: P) => (p.kind === "school_fees" ? "School fees" : p.kind === "vendor_settlement" ? p.vendors?.name ?? "Shop" : `${p.students?.first_name ?? ""} ${p.students?.last_name ?? ""}'s parent`.trim());
  const toSend = (approved ?? []) as unknown as P[];

  return (
    <>
      <PageHeader title="Payouts" description="Send approved payouts from the Flutterwave account, then mark them paid. Check the books against the Flutterwave balance every day." />
      {!bankStorageReady() && (
        <p className="mb-6 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-950">BANK_DATA_KEY isn&apos;t set, so nobody can add a bank account yet. Set it in Vercel (a base64 32-byte key) before switching payouts on.</p>
      )}

      <section aria-labelledby="send" className="mb-8 space-y-3">
        <h2 id="send" className="text-lg font-semibold text-ink">To send ({toSend.length})</h2>
        {toSend.length === 0 ? <p className="text-sm text-muted-foreground">Nothing approved is waiting.</p> : (
          <ul className="surface divide-y divide-border rounded-xl">
            {toSend.map((p) => (
              <li key={p.id} className="space-y-2 px-5 py-4 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-semibold text-ink">{formatKobo(Number(p.net_kobo))} to {p.bank_accounts?.account_name}</p>
                  <p className="text-xs text-muted-foreground">{p.schools?.name} · {who(p)} · approved {p.approved_at ? when(p.approved_at) : ""}</p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
                    {p.bank_accounts?.bank_name} (code {p.bank_accounts?.bank_code}) · ****{p.bank_accounts?.account_last4}
                    <RevealAccount payoutId={p.id} />
                  </span>
                  <span className="flex items-center gap-2">
                    <MarkPayout payoutId={p.id} action="failed" label="Failed" amount={formatKobo(Number(p.net_kobo))} />
                    <MarkPayout payoutId={p.id} action="paid" label="Mark paid" amount={formatKobo(Number(p.net_kobo))} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="books" className="surface mb-8 space-y-4 rounded-xl p-6">
        <h2 id="books" className="text-lg font-semibold text-ink">Books check</h2>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-sm">
          <div><dt className="text-muted-foreground">Should be in the Flutterwave account</dt><dd className="text-xl font-semibold tabular-nums text-ink">{formatKobo(Number(pool ?? 0))}</dd></div>
          <div><dt className="text-muted-foreground">Ledger</dt><dd className="mt-1">{balanced ? <StatusPill tone="green">Balances</StatusPill> : <StatusPill tone="red">Doesn&apos;t balance</StatusPill>}</dd></div>
          <div><dt className="text-muted-foreground">Last check</dt><dd className="mt-1">{checks?.[0] ? <StatusPill tone={checks[0].status === "ok" ? "green" : checks[0].status === "no_balance" ? "slate" : "red"}>{checks[0].status.replace("_", " ")}</StatusPill> : "Never"}</dd></div>
        </dl>
        <BalanceForm />
        {(checks ?? []).length > 0 && (
          <ul className="divide-y divide-border text-sm">
            {(checks ?? []).map((c) => (
              <li key={c.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="text-muted-foreground">{when(c.created_at)} · {c.source}{c.note ? ` · ${c.note}` : ""}</span>
                <span className="tabular-nums">
                  Ledger {formatKobo(Number(c.ledger_pool_kobo))}{c.opay_balance_kobo !== null ? ` · Flutterwave ${formatKobo(Number(c.opay_balance_kobo))}` : ""}
                  {c.difference_kobo ? ` · difference ${formatKobo(Number(c.difference_kobo))}` : ""} · {c.status.replace("_", " ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="recent" className="mb-8 space-y-3">
        <h2 id="recent" className="text-lg font-semibold text-ink">Recently sent or failed</h2>
        {(recent ?? []).length === 0 ? <p className="text-sm text-muted-foreground">None yet.</p> : (
          <ul className="surface divide-y divide-border rounded-xl text-sm">
            {((recent ?? []) as unknown as P[]).map((p) => (
              <li key={p.id} className="flex flex-wrap justify-between gap-2 px-5 py-2.5">
                <span>{formatKobo(Number(p.net_kobo))} · {p.schools?.name} · {who(p)}</span>
                <span className="text-muted-foreground">{p.status === "paid" ? `Paid ${p.paid_at ? when(p.paid_at) : ""} · ref ${p.provider_reference}` : `Failed ${p.updated_at ? when(p.updated_at) : ""}`}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="fees" className="surface space-y-3 rounded-xl p-6">
        <h2 id="fees" className="text-lg font-semibold text-ink">TapIn fees per school</h2>
        <p className="text-sm text-muted-foreground">A percentage of each vendor settlement (default 2.5%), a flat fee per parent withdrawal (default ₦0), and a percentage of each school-fees payout (default 0%).</p>
        <ul className="divide-y divide-border">
          {(schools ?? []).map((s) => {
            const f = feeOf.get(s.id as string);
            return (
              <li key={s.id} className="flex flex-wrap items-end justify-between gap-3 py-3">
                <span className="text-sm font-medium text-ink">{s.name}</span>
                <FeesForm schoolId={s.id as string} feePercent={Number(f?.tapin_fee_bps ?? 250) / 100} withdrawalNaira={Number(f?.withdrawal_fee_kobo ?? 0) / 100} feesPercent={Number(f?.fees_tapin_bps ?? 0) / 100} />
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
