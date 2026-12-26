import type { Metadata } from "next";
import Link from "next/link";
import { Snowflake, Store } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createClient } from "@/lib/supabase/server";
import { formatKobo } from "@/lib/money";
import { CATEGORY_LABEL, declineText, isCategory, type DeclineReason } from "@/lib/pos";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { isAdminRole } from "@/lib/auth/roles";
import { Button } from "@/components/ui/button";
import { BankDialog, ProductDialog, ProductToggle, StatementForm, VendorDialog, type ProductRow, type VendorRow } from "./dialogs";
import { kindLabel } from "./kinds";
import { decideSchoolPayout, refundAsSchool, sendWalletNotices, setChildWallet, settleNow } from "./actions";
import { BANKS } from "@/lib/bank";
import { PAYOUT_STATUS_LABEL, type PayoutStatus } from "@/lib/payouts";

export const metadata: Metadata = { title: "Tuck shop" };

const lagosDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

type PayoutRow = {
  id: string; kind: "vendor_settlement" | "withdrawal"; vendor_id: string | null; student_id: string | null; gross_kobo: number; fee_kobo: number;
  commission_kobo: number; net_kobo: number; status: PayoutStatus; provider_reference: string | null; note: string | null; created_at: string; paid_at: string | null;
  bank_accounts: { bank_name: string; account_name: string; account_last4: string } | null;
};

type Sale = {
  id: string; vendor_id: string; student_id: string | null; total_kobo: number; status: "approved" | "declined" | "unpaid" | "refunded";
  reason: DeclineReason | null; blocked_item: string | null; offline: boolean; sold_at: string; sale_date: string;
};

export default async function WalletPage() {
  const user = await requireSchoolArea("wallet");
  await requireFeature(user.schoolId, "wallet");
  const canEdit = isAdminRole(user.role); // the accountant and cashier see the shop, its sales and payouts, and change nothing
  const supabase = await createClient();
  const today = lagosDay();
  const [{ data: vendors }, { data: products }, { data: sales }, { data: unpaid }, { data: frozen }, { data: tills }, { data: vendorWallets }, { data: banks }, { data: payouts }] = await Promise.all([
    supabase.from("vendors").select("id, name, kind, contact_phone, status, payout_schedule, commission_percent").order("name"),
    supabase.from("products").select("id, vendor_id, name, price_kobo, category, active").order("sort").order("name"),
    supabase.from("sales").select("id, vendor_id, student_id, total_kobo, status, reason, blocked_item, offline, sold_at, sale_date")
      .order("created_at", { ascending: false }).limit(40),
    supabase.from("sales").select("id, vendor_id, student_id, total_kobo, status, reason, blocked_item, offline, sold_at, sale_date")
      .eq("status", "unpaid").order("sold_at", { ascending: false }).limit(100),
    supabase.from("wallets").select("id, student_id, balance_kobo").eq("kind", "student").eq("status", "frozen").limit(200),
    supabase.from("devices").select("vendor_id").not("vendor_id", "is", null).is("revoked_at", null),
    supabase.from("wallets").select("vendor_id, balance_kobo, held_kobo").eq("kind", "vendor"),
    supabase.from("bank_accounts").select("vendor_id, bank_name, account_last4").eq("owner", "vendor").eq("status", "active"),
    supabase.from("payouts").select("id, kind, vendor_id, student_id, gross_kobo, fee_kobo, commission_kobo, net_kobo, status, provider_reference, note, created_at, paid_at, bank_accounts(bank_name, account_name, account_last4)")
      .in("kind", ["vendor_settlement", "withdrawal"]).order("created_at", { ascending: false }).limit(40), // fee payouts are on the Fees page
  ]);

  const studentIds = [...new Set([...(sales ?? []), ...(unpaid ?? [])].map((s) => s.student_id).concat((frozen ?? []).map((w) => w.student_id)).concat((payouts ?? []).map((p) => p.student_id)).filter((x): x is string => !!x))];
  const { data: students } = studentIds.length
    ? await supabase.from("students").select("id, first_name, last_name").in("id", studentIds)
    : { data: [] as { id: string; first_name: string; last_name: string }[] };
  const name = new Map((students ?? []).map((s) => [s.id, `${s.first_name} ${s.last_name}`]));
  const shop = new Map((vendors ?? []).map((v) => [v.id, v.name]));
  const tillCount = new Map<string, number>();
  for (const t of tills ?? []) if (t.vendor_id) tillCount.set(t.vendor_id, (tillCount.get(t.vendor_id) ?? 0) + 1);

  const todays = (sales ?? []).filter((s) => s.sale_date === today && s.status === "approved") as Sale[];
  const takings = todays.reduce((n, s) => n + Number(s.total_kobo), 0);
  const list = ((vendors ?? []) as (VendorRow & { commission_percent: number | string })[]).map((v) => ({ ...v, commission_percent: Number(v.commission_percent) }));
  const owed = new Map((vendorWallets ?? []).map((w) => [w.vendor_id as string, Number(w.balance_kobo) - Number(w.held_kobo)]));
  const bankOf = new Map((banks ?? []).map((b) => [b.vendor_id as string, { bank_name: b.bank_name as string, account_last4: b.account_last4 as string }]));
  const bankList = BANKS.map(({ code, name }) => ({ code, name }));
  const weekStart = (() => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })();
  const allPayouts = (payouts ?? []) as unknown as PayoutRow[];
  const waiting = allPayouts.filter((p) => p.status === "pending_approval");
  const inFlight = allPayouts.filter((p) => p.status === "approved");
  const done = allPayouts.filter((p) => p.status !== "pending_approval" && p.status !== "approved").slice(0, 10);
  const who = (p: PayoutRow) => (p.kind === "vendor_settlement" ? shop.get(p.vendor_id ?? "") ?? "Shop" : `${name.get(p.student_id ?? "") ?? "Student"} (parent withdrawal)`);

  return (
    <>
      <PageHeader title="Tuck shop" description="Shops, the items on each till, and what children bought with their cards.">
        <div className="flex flex-wrap gap-2">
          {!canEdit && <p className="text-sm text-muted-foreground">View only. The Director or a school admin makes changes.</p>}
          {canEdit && list.length > 0 && (
            <ConfirmAction action={sendWalletNotices} fields={{}} destructive={false}
              title="Send the end-of-term wallet message?"
              description="Every parent whose child has money in their wallet gets a WhatsApp message: the balance carries over to next term, or they can reply WITHDRAW to have it paid to their bank account. Use it at the end of term, or after children leave."
              confirmLabel="Send to parents" trigger={<Button variant="outline">End-of-term message</Button>} />
          )}
          {canEdit && <VendorDialog />}
        </div>
      </PageHeader>

      {list.length === 0 ? (
        <EmptyState icon={<Store className="size-7" aria-hidden />} title="No shops yet"
          body={canEdit ? "Add your tuck shop or canteen, put its items on the till, then register an Android phone as its till on the Devices page." : "The school hasn't set up a shop yet."}
          action={canEdit ? <VendorDialog /> : undefined} />
      ) : (
        <div className="space-y-8">
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Sales today" value={String(todays.length)} hint="Of the latest 40" />
            <Stat label="Taken today" value={formatKobo(takings)} />
            <Stat label="Unpaid offline sales" value={String((unpaid ?? []).length)} tone={(unpaid ?? []).length ? "amber" : undefined} />
            <Stat label="Frozen cards" value={String((frozen ?? []).length)} />
          </dl>

          <section aria-labelledby="shops" className="space-y-4">
            <h2 id="shops" className="text-lg font-semibold text-ink">Shops and items</h2>
            {list.map((v) => {
              const items = ((products ?? []) as ProductRow[]).filter((p) => p.vendor_id === v.id);
              const tillsHere = tillCount.get(v.id) ?? 0;
              return (
                <article key={v.id} className="surface rounded-xl">
                  <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
                    <div>
                      <p className="font-semibold text-ink">{v.name} <span className="font-normal text-muted-foreground">· {kindLabel(v.kind)}</span></p>
                      <p className="text-xs text-muted-foreground">
                        {tillsHere ? `${tillsHere} till${tillsHere === 1 ? "" : "s"}` : <>No till yet. <Link href="/devices" className="underline">Register one on Devices</Link>.</>}
                        {v.contact_phone ? ` · ${v.contact_phone}` : ""}
                        {` · paid ${v.payout_schedule === "daily" ? "every weekday" : "weekly"}`}{v.commission_percent ? ` · ${v.commission_percent}% school commission` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {v.status === "active" ? <StatusPill tone="green">Open</StatusPill> : <StatusPill tone="slate">Closed</StatusPill>}
                      {canEdit && <VendorDialog existing={v} />}
                      {canEdit && <ProductDialog vendorId={v.id} />}
                    </div>
                  </header>
                  <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border bg-muted/30 px-5 py-3 text-sm">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>Owed to the shop: <strong className="tabular-nums text-ink">{formatKobo(owed.get(v.id) ?? 0)}</strong></span>
                      {canEdit && <BankDialog vendorId={v.id} vendorName={v.name} banks={bankList} current={bankOf.get(v.id) ?? null} />}
                      {canEdit && (owed.get(v.id) ?? 0) > 0 && bankOf.has(v.id) && (
                        <ConfirmAction action={settleNow} fields={{ vendor_id: v.id }} destructive={false} title={`Settle ${v.name} now?`}
                          description="Works out what the shop is owed (minus TapIn's fee and your commission) and holds it for payment. You approve it below, then TapIn pays it to the shop's bank account."
                          confirmLabel="Settle now" trigger={<Button variant="outline" size="sm">Settle now</Button>} />
                      )}
                    </div>
                    <StatementForm vendorId={v.id} from={weekStart} to={today} />
                  </div>
                  {items.length === 0 ? (
                    <p className="px-5 py-4 text-sm text-muted-foreground">No items yet. Add what the shop sells and it appears as buttons on the till.</p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {items.map((p) => (
                        <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
                          <span className={p.active ? "text-ink" : "text-muted-foreground line-through"}>
                            {p.name} <span className="text-muted-foreground no-underline">· {isCategory(p.category) ? CATEGORY_LABEL[p.category] : p.category}</span>
                          </span>
                          <span className="flex items-center gap-1">
                            <span className="mr-2 tabular-nums font-medium">{formatKobo(Number(p.price_kobo))}</span>
                            {canEdit && <ProductDialog vendorId={v.id} existing={p} />}
                            {canEdit && <ProductToggle product={p} />}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              );
            })}
          </section>

          {(waiting.length > 0 || inFlight.length > 0 || done.length > 0) && (
            <section aria-labelledby="payouts" className="space-y-3">
              <h2 id="payouts" className="text-lg font-semibold text-ink">Payouts</h2>
              <p className="text-sm text-muted-foreground">Shop settlements and parents&apos; withdrawals. Nothing is paid until you approve it; TapIn then sends the bank transfer, usually within 2 working days. Cancelling puts the money back in the wallet.</p>
              <ul className="surface divide-y divide-border rounded-xl">
                {[...waiting, ...inFlight, ...done].map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{who(p)}: {formatKobo(Number(p.net_kobo))}</p>
                      <p className="text-xs text-muted-foreground">
                        To {p.bank_accounts?.bank_name} ****{p.bank_accounts?.account_last4} ({p.bank_accounts?.account_name}) · {when(p.created_at)}
                        {Number(p.fee_kobo) + Number(p.commission_kobo) > 0 ? ` · from ${formatKobo(Number(p.gross_kobo))}, TapIn fee ${formatKobo(Number(p.fee_kobo))}${Number(p.commission_kobo) ? `, your commission ${formatKobo(Number(p.commission_kobo))}` : ""}` : ""}
                        {p.provider_reference ? ` · ref ${p.provider_reference}` : ""}{p.note && p.status !== "paid" ? ` · ${p.note}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusPill tone={p.status === "paid" ? "green" : p.status === "pending_approval" ? "amber" : p.status === "approved" ? "teal" : "slate"}>{PAYOUT_STATUS_LABEL[p.status]}</StatusPill>
                      {canEdit && p.status === "pending_approval" && (
                        <ConfirmAction action={decideSchoolPayout} fields={{ payout_id: p.id, action: "approve" }} destructive={false} title={`Approve ${formatKobo(Number(p.net_kobo))} to ${who(p)}?`}
                          description={`TapIn will pay it to ${p.bank_accounts?.bank_name} ****${p.bank_accounts?.account_last4} in the name of ${p.bank_accounts?.account_name}. Check the name is right before approving.`}
                          confirmLabel="Approve" trigger={<Button size="sm">Approve</Button>} />
                      )}
                      {canEdit && (p.status === "pending_approval" || p.status === "approved") && (
                        <ConfirmAction action={decideSchoolPayout} fields={{ payout_id: p.id, action: "cancel" }} title="Cancel this payout?"
                          description="The money goes back into the wallet. For a parent's withdrawal, tell them why."
                          confirmLabel="Cancel payout" trigger={<Button variant="ghost" size="sm">Cancel</Button>} />
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(unpaid ?? []).length > 0 && (
            <section aria-labelledby="unpaid" className="space-y-3">
              <h2 id="unpaid" className="text-lg font-semibold text-ink">Unpaid offline sales</h2>
              <p className="text-sm text-muted-foreground">These were sold while a till was offline and went past what the child could spend when they synced. Nothing was taken from the wallet: settle them with the parent.</p>
              <SalesTable rows={unpaid as Sale[]} name={name} shop={shop} canEdit={canEdit} />
            </section>
          )}

          {(frozen ?? []).length > 0 && (
            <section aria-labelledby="frozen" className="space-y-3">
              <h2 id="frozen" className="text-lg font-semibold text-ink">Frozen cards</h2>
              <p className="text-sm text-muted-foreground">A parent replied LOST, or the school froze the card. The money is safe; the till refuses the card until it&apos;s unfrozen.</p>
              <ul className="surface divide-y divide-border rounded-xl">
                {(frozen ?? []).map((w) => (
                  <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                    <span className="flex items-center gap-2 text-ink"><Snowflake className="size-4 text-sky-600" aria-hidden /> {name.get(w.student_id ?? "") ?? "Student"}</span>
                    {canEdit && <ConfirmAction action={setChildWallet} fields={{ wallet_id: w.id, status: "active" }} destructive={false}
                      title={`Unfreeze ${name.get(w.student_id ?? "") ?? "this card"}?`}
                      description="Only unfreeze once the child has their card back or a new one. The parent can also reply FOUND on WhatsApp."
                      confirmLabel="Unfreeze" trigger={<Button variant="outline" size="sm">Unfreeze</Button>} />}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="recent" className="space-y-3">
            <h2 id="recent" className="text-lg font-semibold text-ink">Latest sales</h2>
            {(sales ?? []).length === 0
              ? <p className="text-sm text-muted-foreground">No sales yet.</p>
              : <SalesTable rows={sales as Sale[]} name={name} shop={shop} canEdit={canEdit} />}
          </section>
        </div>
      )}
    </>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "amber" }) {
  return (
    <div className={`surface rounded-xl px-4 py-3 ${tone === "amber" ? "ring-1 ring-amber-300" : ""}`}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums text-ink">{value}</dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

function SalesTable({ rows, name, shop, canEdit }: { rows: Sale[]; name: Map<string, string>; shop: Map<string, string>; canEdit: boolean }) {
  return (
    <div className="surface overflow-x-auto rounded-xl">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="bg-muted/60 text-left text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-3 font-medium">When</th>
            <th scope="col" className="px-4 py-3 font-medium">Child</th>
            <th scope="col" className="px-4 py-3 font-medium">Shop</th>
            <th scope="col" className="px-4 py-3 text-right font-medium">Amount</th>
            <th scope="col" className="px-4 py-3 font-medium">Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id} className="border-t border-border">
              <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">{when(s.sold_at)}{s.offline ? " · offline" : ""}</td>
              <td className="px-4 py-2.5 text-ink">{s.student_id ? name.get(s.student_id) ?? "Student" : "Unknown card"}</td>
              <td className="px-4 py-2.5 text-muted-foreground">{shop.get(s.vendor_id) ?? "—"}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatKobo(Number(s.total_kobo))}</td>
              <td className="px-4 py-2.5">
                {s.status === "approved" ? (
                  <span className="flex items-center gap-2"><StatusPill tone="green">Paid</StatusPill>
                    {canEdit && <ConfirmAction action={refundAsSchool} fields={{ sale_id: s.id }} title={`Refund ${formatKobo(Number(s.total_kobo))}?`}
                      description="The money goes back to the child's wallet from the shop's takings, and the parent gets a message."
                      confirmLabel="Refund" trigger={<Button variant="ghost" size="sm">Refund</Button>} />}
                  </span>
                ) : s.status === "refunded" ? <StatusPill tone="slate">Refunded</StatusPill>
                  : s.status === "unpaid" ? <StatusPill tone="amber">Unpaid</StatusPill>
                  : <span title={declineText(s, null)}><StatusPill tone="slate">Declined</StatusPill> <span className="text-xs text-muted-foreground">{declineText(s, null).split(".")[0]}</span></span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
