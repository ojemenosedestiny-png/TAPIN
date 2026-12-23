import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { brandById } from "@/lib/brand-server";
import { monthLabel } from "@/lib/payroll";
import { payAccess, paySettings, runIn, runLines } from "@/lib/payroll-server";
import { Payslip } from "@/components/payroll/payslip";
import { PrintButton } from "../../../../reports/print-button";
import { NoPayAccess } from "../../../no-access";

export const metadata: Metadata = { title: "Payslips" };

/** Every payslip of an approved payroll, one per A4 page when printed. */
export default async function RunPayslips({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSchoolArea("payroll");
  await requireFeature(user.schoolId, "payroll");
  const db = createAdminClient();
  const access = await payAccess(db, user);
  if (!access.sees) return <NoPayAccess />;
  const run = await runIn(db, user.schoolId, id);
  if (!run) notFound();
  if (run.status !== "approved" && run.status !== "paid") {
    return <p className="surface rounded-xl p-5 text-sm text-muted-foreground">Payslips are ready once the Director approves {monthLabel(run.month)}. <Link href={`/payroll/run/${run.id}`} className="font-medium text-brand">Back to the payroll</Link></p>;
  }
  const [lines, brand, settings, { data: school }] = await Promise.all([
    runLines(db, run.id), brandById(user.schoolId), paySettings(db, user.schoolId), db.from("schools").select("address").eq("id", user.schoolId).single(),
  ]);

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={`/payroll/run/${run.id}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> {monthLabel(run.month)}</Link>
        <PrintButton />
      </div>
      <div className="mx-auto max-w-3xl space-y-6 print:max-w-none print:space-y-0">
        {lines.map((l) => (
          <Payslip key={l.id} v={{ line: l, month: run.month, status: run.status, schoolId: user.schoolId, note: settings.payslip_note, paidAt: run.paid_at }}
            brand={brand} address={(school?.address as string) ?? null} />
        ))}
      </div>
    </>
  );
}
