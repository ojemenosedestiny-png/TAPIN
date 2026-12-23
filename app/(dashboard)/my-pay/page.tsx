import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, WalletCards } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKobo } from "@/lib/money";
import { RUN_STATUS_LABEL, RUN_TONE, monthLabel } from "@/lib/payroll";
import { myPayslips } from "@/lib/payroll-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "My payslips" };

export default async function MyPayPage() {
  const user = await requireSchoolArea("my-pay");
  await requireFeature(user.schoolId, "payroll");
  const db = createAdminClient();
  const { data: me } = await db.from("users").select("staff_id").eq("id", user.id).maybeSingle();
  const staffId = (me?.staff_id as string | null) ?? null;
  const slips = staffId ? await myPayslips(db, user.schoolId, staffId) : [];

  return (
    <>
      <PageHeader title="My payslips" description="Your own pay, once the Director approves each month. Nobody else's." />
      {!staffId ? (
        <EmptyState icon={<WalletCards className="size-5" />} title="Not linked to a staff record" body="Your login isn't linked to your staff record yet, so TapIn can't find your payslips. Ask an admin to link it on the Staff page." />
      ) : slips.length === 0 ? (
        <EmptyState icon={<WalletCards className="size-5" />} title="No payslips yet" body="Your payslip shows here once a month's payroll is approved." />
      ) : (
        <ul className="surface divide-y divide-border rounded-xl">
          {slips.map((s) => (
            <li key={s.id}>
              <Link href={`/my-pay/${s.id}`} className="flex items-center gap-4 p-4 hover:bg-muted/40">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink">{monthLabel(s.month)}</span>
                  <span className="block text-sm text-muted-foreground">Gross {formatKobo(s.gross)}</span>
                </span>
                <span className="text-right font-heading text-lg font-semibold tabular-nums text-ink">{formatKobo(s.net)}<span className="block text-xs font-normal text-muted-foreground">net</span></span>
                <span className={cn("hidden rounded-full px-2.5 py-0.5 text-xs font-medium sm:inline", RUN_TONE[s.status])}>{RUN_STATUS_LABEL[s.status]}</span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
