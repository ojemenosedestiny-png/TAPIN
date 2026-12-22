import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { brandById } from "@/lib/brand-server";
import { formatKobo } from "@/lib/money";
import { METHOD_LABEL, receiptNo } from "@/lib/parent-portal";
import { myFamily, receiptFor } from "@/lib/parent-portal-server";
import { PortalFrame } from "@/components/parent/portal-frame";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolWordmark } from "@/components/brand/school-logo";
import { PrintButton } from "@/app/(dashboard)/reports/print-button";

export const metadata: Metadata = { title: "Receipt" };

async function ReceiptView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const fam = await myFamily();
  if (!fam) redirect("/parent");
  const r = await receiptFor(createAdminClient(), id, fam.kids);
  if (!r) notFound();
  const brand = await brandById(r.schoolId);
  const owing = Math.max(0, r.billTotalKobo - r.billPaidKobo);
  const paidOn = new Date(r.paidAt).toLocaleString("en-NG", { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: r.timezone });
  const row = (k: string, v: string) => <div className="flex justify-between gap-4 py-2.5"><dt className="text-muted-foreground">{k}</dt><dd className="text-right font-medium text-ink">{v}</dd></div>;
  return (
    <div className="space-y-4">
      {brand && <BrandStyle brand={brand} />}
      <div className="flex justify-end print:hidden"><PrintButton /></div>
      <article className="motion-rise rounded-2xl border border-border bg-card p-6 sm:p-8 print:border-0 print:p-0" aria-label="Receipt">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
          {brand ? <SchoolWordmark brand={brand} /> : <p className="font-semibold text-ink">{r.school}</p>}
          <div className="text-right">
            <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">Receipt</p>
            <p className="font-heading text-lg font-semibold tabular-nums text-ink">No. {receiptNo(r.reference)}</p>
          </div>
        </header>
        <div className="py-6 text-center">
          <p className="text-sm text-muted-foreground">Amount received</p>
          <p className="mt-1 font-heading text-4xl font-semibold tabular-nums text-ink">{formatKobo(r.amountKobo)}</p>
        </div>
        <dl className="divide-y divide-border border-y border-border text-sm">
          {row("Pupil", r.child)}
          {r.className && row("Class", r.className)}
          {row("For", r.term ? `School fees, ${r.term}` : "School fees")}
          {row("Paid", paidOn)}
          {row("How", METHOD_LABEL[r.method] ?? r.method)}
          {row("Reference", r.reference)}
        </dl>
        <dl className="mt-4 grid grid-cols-3 gap-3 rounded-xl bg-muted/50 p-3 text-sm print:bg-transparent">
          <div><dt className="text-xs text-muted-foreground">Term bill</dt><dd className="font-semibold tabular-nums text-ink">{formatKobo(r.billTotalKobo)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Paid so far</dt><dd className="font-semibold tabular-nums text-ink">{formatKobo(r.billPaidKobo)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Still to pay</dt><dd className="font-semibold tabular-nums text-ink">{formatKobo(owing)}</dd></div>
        </dl>
        <p className="mt-6 text-center text-xs text-muted-foreground">Issued by {r.school} through TapIn. Keep this receipt for your records.</p>
      </article>
    </div>
  );
}

export default function ReceiptPage(props: { params: Promise<{ id: string }> }) {
  return <PortalFrame back={{ href: "/parent", label: "My children" }}><ReceiptView {...props} /></PortalFrame>;
}
