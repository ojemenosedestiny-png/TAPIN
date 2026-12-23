import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, Landmark, Settings, Users } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKobo } from "@/lib/money";
import { RUN_STATUS_LABEL, RUN_TONE, monthLabel, runMonths } from "@/lib/payroll";
import { components, payAccess, runs, staffPayList, todayIn } from "@/lib/payroll-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { StartRun } from "./forms";
import { NoPayAccess } from "./no-access";

export const metadata: Metadata = { title: "Payroll" };

export default async function PayrollPage() {
  const user = await requireSchoolArea("payroll");
  await requireFeature(user.schoolId, "payroll");
  const db = createAdminClient();
  const access = await payAccess(db, user);
  if (!access.sees) return <NoPayAccess />;
  const [{ data: school }, list, comps, staff] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(), runs(db, user.schoolId), components(db, user.schoolId), staffPayList(db, user.schoolId),
  ]);
  const months = runMonths(todayIn(school?.timezone ?? "Africa/Lagos"));
  const live = list.filter((r) => r.status !== "cancelled");
  const set = staff.filter((s) => s.set && s.onPayroll && s.basic > 0);
  const noBank = set.filter((s) => s.method === "bank" && !s.bank);
  const waiting = live.find((r) => r.status === "submitted");

  const steps = [
    { done: comps.length > 0, label: "Allowances and deductions", body: comps.length ? `${comps.length} set up` : "Housing, transport, tax, loans… (optional)", href: "/payroll/setup" },
    { done: set.length > 0, label: "Each person's pay", body: `${set.length} of ${staff.length} staff have pay set`, href: "/payroll/staff" },
    { done: set.length > 0 && noBank.length === 0, label: "Salary accounts", body: noBank.length ? `${noBank.length} paid by bank without an account` : set.length ? "Everyone paid by bank has one" : "Added on each person's pay page", href: "/payroll/staff" },
  ];

  return (
    <>
      <PageHeader title="Payroll" description="Salaries worked out each month, approved by the Director, then paid by the school. TapIn never moves the money.">
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button asChild variant="outline"><Link href="/payroll/staff"><Users className="size-4" aria-hidden /> Staff pay</Link></Button>
          <Button asChild variant="outline"><Link href="/payroll/setup"><Settings className="size-4" aria-hidden /> Settings</Link></Button>
        </div>
      </PageHeader>

      {waiting && access.director && (
        <Link href={`/payroll/run/${waiting.id}`} className="mb-6 flex items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 hover:bg-amber-100">
          <span className="flex-1"><span className="block font-medium">{monthLabel(waiting.month)} is waiting for your approval</span>
            <span className="text-sm">{waiting.staff_count} staff · {formatKobo(waiting.net_kobo)} net</span></span>
          <ChevronRight className="size-4" aria-hidden />
        </Link>
      )}

      <section className="mb-8 grid gap-3 sm:grid-cols-3">
        {steps.map((s, i) => (
          <Link key={s.label} href={s.href} className="surface flex gap-3 rounded-xl p-4 transition-colors hover:bg-muted/40">
            <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold", s.done ? "bg-emerald-100 text-emerald-900" : "bg-muted text-ink")} aria-hidden>{s.done ? "✓" : i + 1}</span>
            <span className="min-w-0"><span className="block font-medium text-ink">{s.label}</span><span className="block text-sm text-muted-foreground">{s.body}</span></span>
          </Link>
        ))}
      </section>

      <section className="surface mb-8 rounded-xl p-5">
        <h2 className="mb-1 font-heading text-lg font-semibold text-ink">Start a month</h2>
        <p className="mb-4 text-sm text-muted-foreground">Works out everyone&apos;s pay from their set-up, with this month&apos;s card-tap attendance alongside. You can still change it before submitting.</p>
        <StartRun months={months} taken={live.map((r) => r.month)} />
      </section>

      <section>
        <h2 className="mb-3 font-heading text-lg font-semibold text-ink">Payrolls</h2>
        {list.length === 0 ? (
          <div className="surface flex flex-col items-center rounded-xl px-6 py-12 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-brand-light text-brand"><Landmark className="size-5" aria-hidden /></span>
            <p className="mt-3 font-medium text-ink">No payrolls yet</p>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">Set up each person&apos;s pay, then start this month&apos;s payroll above.</p>
          </div>
        ) : (
          <ul className="surface divide-y divide-border rounded-xl">
            {list.map((r) => (
              <li key={r.id}>
                <Link href={`/payroll/run/${r.id}`} className="flex items-center gap-4 p-4 hover:bg-muted/40">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-medium text-ink">{monthLabel(r.month)}</span>
                      <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", RUN_TONE[r.status])}>{RUN_STATUS_LABEL[r.status]}</span>
                    </span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">{r.staff_count} staff · gross {formatKobo(r.gross_kobo)}</span>
                  </span>
                  <span className="shrink-0 text-right font-heading text-lg font-semibold tabular-nums text-ink">{formatKobo(r.net_kobo)}<span className="block text-xs font-normal text-muted-foreground">net</span></span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
