import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKobo } from "@/lib/money";
import { maskAccount } from "@/lib/bank";
import { workOutPay } from "@/lib/payroll";
import { components, payAccess, staffPayList } from "@/lib/payroll-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { cn } from "@/lib/utils";
import { NoPayAccess } from "../no-access";

export const metadata: Metadata = { title: "Staff pay" };

export default async function StaffPayPage() {
  const user = await requireSchoolArea("payroll");
  await requireFeature(user.schoolId, "payroll");
  const db = createAdminClient();
  const access = await payAccess(db, user);
  if (!access.sees) return <NoPayAccess />;
  const [staff, comps] = await Promise.all([staffPayList(db, user.schoolId), components(db, user.schoolId)]);
  const rows = staff.map((s) => ({ ...s, net: s.set && s.basic ? workOutPay({ basicKobo: s.basic, components: comps, own: s.items, settings: access.settings }).net : null }));
  const total = rows.reduce((t, r) => t + (r.onPayroll && r.net ? r.net : 0), 0);

  return (
    <>
      <Link href="/payroll" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Payroll</Link>
      <PageHeader title="Staff pay" description={`${rows.filter((r) => r.net).length} of ${rows.length} staff set up · ${formatKobo(total)} net a month`} />
      {rows.length === 0 ? (
        <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No staff yet. Add staff on the <Link href="/staff" className="font-medium text-brand underline-offset-4 hover:underline">Staff</Link> page first.</p>
      ) : (
        <ul className="surface divide-y divide-border rounded-xl">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/payroll/staff/${r.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-4 hover:bg-muted/40">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink">{r.name}</span>
                  <span className="block text-sm text-muted-foreground">
                    {!r.set ? "Pay not set" : r.method === "cash" ? "Paid in cash" : r.bank ? `${r.bank.name} ${maskAccount(r.bank.last4)}` : <span className="text-amber-800">No bank account</span>}
                    {r.set && !r.onPayroll && " · Not on payroll"}
                  </span>
                </span>
                <span className={cn("text-right tabular-nums", r.net ? "font-medium text-ink" : "text-muted-foreground")}>
                  {r.net ? formatKobo(r.net) : "—"}{r.net ? <span className="block text-xs font-normal text-muted-foreground">net a month</span> : null}
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
