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
import { Button } from "@/components/ui/button";
import { ProductDialog, ProductToggle, VendorDialog, kindLabel, type ProductRow, type VendorRow } from "./dialogs";
import { setChildWallet } from "./actions";

export const metadata: Metadata = { title: "Tuck shop" };

const lagosDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

type Sale = {
  id: string; vendor_id: string; student_id: string | null; total_kobo: number; status: "approved" | "declined" | "unpaid";
  reason: DeclineReason | null; blocked_item: string | null; offline: boolean; sold_at: string; sale_date: string;
};

export default async function WalletPage() {
  const user = await requireSchoolArea("wallet");
  await requireFeature(user.schoolId, "wallet");
  const supabase = await createClient();
  const today = lagosDay();
  const [{ data: vendors }, { data: products }, { data: sales }, { data: unpaid }, { data: frozen }, { data: tills }] = await Promise.all([
    supabase.from("vendors").select("id, name, kind, contact_phone, status").order("name"),
    supabase.from("products").select("id, vendor_id, name, price_kobo, category, active").order("sort").order("name"),
    supabase.from("sales").select("id, vendor_id, student_id, total_kobo, status, reason, blocked_item, offline, sold_at, sale_date")
      .order("created_at", { ascending: false }).limit(40),
    supabase.from("sales").select("id, vendor_id, student_id, total_kobo, status, reason, blocked_item, offline, sold_at, sale_date")
      .eq("status", "unpaid").order("sold_at", { ascending: false }).limit(100),
    supabase.from("wallets").select("id, student_id, balance_kobo").eq("kind", "student").eq("status", "frozen").limit(200),
    supabase.from("devices").select("vendor_id").not("vendor_id", "is", null).is("revoked_at", null),
  ]);

  const studentIds = [...new Set([...(sales ?? []), ...(unpaid ?? [])].map((s) => s.student_id).concat((frozen ?? []).map((w) => w.student_id)).filter((x): x is string => !!x))];
  const { data: students } = studentIds.length
    ? await supabase.from("students").select("id, first_name, last_name").in("id", studentIds)
    : { data: [] as { id: string; first_name: string; last_name: string }[] };
  const name = new Map((students ?? []).map((s) => [s.id, `${s.first_name} ${s.last_name}`]));
  const shop = new Map((vendors ?? []).map((v) => [v.id, v.name]));
  const tillCount = new Map<string, number>();
  for (const t of tills ?? []) if (t.vendor_id) tillCount.set(t.vendor_id, (tillCount.get(t.vendor_id) ?? 0) + 1);

  const todays = (sales ?? []).filter((s) => s.sale_date === today && s.status === "approved") as Sale[];
  const takings = todays.reduce((n, s) => n + Number(s.total_kobo), 0);
  const list = (vendors ?? []) as VendorRow[];

  return (
    <>
      <PageHeader title="Tuck shop" description="Shops, the items on each till, and what children bought with their cards.">
        <VendorDialog />
      </PageHeader>

      {list.length === 0 ? (
        <EmptyState icon={<Store className="size-7" aria-hidden />} title="No shops yet"
          body="Add your tuck shop or canteen, put its items on the till, then register an Android phone as its till on the Devices page."
          action={<VendorDialog />} />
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
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {v.status === "active" ? <StatusPill tone="green">Open</StatusPill> : <StatusPill tone="slate">Closed</StatusPill>}
                      <VendorDialog existing={v} />
                      <ProductDialog vendorId={v.id} />
                    </div>
                  </header>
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
                            <ProductDialog vendorId={v.id} existing={p} />
                            <ProductToggle product={p} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              );
            })}
          </section>

          {(unpaid ?? []).length > 0 && (
            <section aria-labelledby="unpaid" className="space-y-3">
              <h2 id="unpaid" className="text-lg font-semibold text-ink">Unpaid offline sales</h2>
              <p className="text-sm text-muted-foreground">These were sold while a till was offline and went past what the child could spend when they synced. Nothing was taken from the wallet: settle them with the parent.</p>
              <SalesTable rows={unpaid as Sale[]} name={name} shop={shop} />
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
                    <ConfirmAction action={setChildWallet} fields={{ wallet_id: w.id, status: "active" }} destructive={false}
                      title={`Unfreeze ${name.get(w.student_id ?? "") ?? "this card"}?`}
                      description="Only unfreeze once the child has their card back or a new one. The parent can also reply FOUND on WhatsApp."
                      confirmLabel="Unfreeze" trigger={<Button variant="outline" size="sm">Unfreeze</Button>} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="recent" className="space-y-3">
            <h2 id="recent" className="text-lg font-semibold text-ink">Latest sales</h2>
            {(sales ?? []).length === 0
              ? <p className="text-sm text-muted-foreground">No sales yet.</p>
              : <SalesTable rows={sales as Sale[]} name={name} shop={shop} />}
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

function SalesTable({ rows, name, shop }: { rows: Sale[]; name: Map<string, string>; shop: Map<string, string> }) {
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
                {s.status === "approved" ? <StatusPill tone="green">Paid</StatusPill>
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
