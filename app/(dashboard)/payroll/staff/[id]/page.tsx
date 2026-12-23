import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKobo } from "@/lib/money";
import { BANKS, maskAccount } from "@/lib/bank";
import { workOutPay } from "@/lib/payroll";
import { components, payAccess, staffPayList } from "@/lib/payroll-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { StaffBankDialog, StaffPayForm } from "../../forms";
import { NoPayAccess } from "../../no-access";

export const metadata: Metadata = { title: "Staff pay" };

export default async function StaffPayDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSchoolArea("payroll");
  await requireFeature(user.schoolId, "payroll");
  const db = createAdminClient();
  const access = await payAccess(db, user);
  if (!access.sees) return <NoPayAccess />;
  const [staff, comps] = await Promise.all([staffPayList(db, user.schoolId), components(db, user.schoolId)]);
  const s = staff.find((x) => x.id === id);
  if (!s) notFound();
  const w = s.basic ? workOutPay({ basicKobo: s.basic, components: comps, own: s.items, settings: access.settings }) : null;

  return (
    <>
      <Link href="/payroll/staff" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Staff pay</Link>
      <PageHeader title={s.name} description="Monthly pay and salary account." />
      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <section className="surface rounded-xl p-5">
          <StaffPayForm staffId={s.id} basic={s.basic} method={s.method} onPayroll={s.onPayroll} items={s.items} comps={comps} />
        </section>
        <div className="space-y-6">
          <section className="surface rounded-xl p-5">
            <h2 className="mb-3 font-heading text-lg font-semibold text-ink">A month&apos;s pay</h2>
            {!w ? <p className="text-sm text-muted-foreground">Enter the basic pay to see it worked out.</p> : (
              <dl className="space-y-1.5 text-sm">
                <Row label="Basic" value={formatKobo(s.basic)} />
                {w.items.map((i) => <Row key={i.name} label={i.name} value={`${i.kind === "deduction" ? "−" : "+"}${formatKobo(i.kobo)}`} muted={i.kind === "deduction"} />)}
                <div className="my-2 border-t border-border" />
                <Row label="Gross" value={formatKobo(w.gross)} />
                <Row label="Deductions" value={formatKobo(w.deductions)} />
                <div className="flex items-baseline justify-between pt-1"><dt className="font-medium text-ink">Net pay</dt><dd className="font-heading text-xl font-semibold tabular-nums text-ink">{formatKobo(w.net)}</dd></div>
                {w.employerPension > 0 && <p className="pt-1 text-xs text-muted-foreground">The school adds {formatKobo(w.employerPension)} pension.</p>}
              </dl>
            )}
          </section>
          <section className="surface rounded-xl p-5">
            <h2 className="mb-1 font-heading text-lg font-semibold text-ink">Salary account</h2>
            {s.bank
              ? <p className="mb-3 text-sm text-ink">{s.bank.name} {maskAccount(s.bank.last4)}<span className="block text-muted-foreground">{s.bank.accountName}</span></p>
              : <p className="mb-3 text-sm text-muted-foreground">{s.method === "cash" ? "Paid in cash, so none is needed." : "None yet. It's needed before the payroll can be submitted."}</p>}
            <StaffBankDialog staffId={s.id} banks={BANKS} current={s.bank} />
          </section>
        </div>
      </div>
    </>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className={muted ? "tabular-nums text-muted-foreground" : "tabular-nums text-ink"}>{value}</dd></div>;
}
