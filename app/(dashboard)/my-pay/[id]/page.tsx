import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { brandById } from "@/lib/brand-server";
import { payslipForLine } from "@/lib/payroll-server";
import { Payslip } from "@/components/payroll/payslip";
import { PrintButton } from "../../reports/print-button";

export const metadata: Metadata = { title: "Payslip" };

/** One of my own payslips: only mine, and only once approved. */
export default async function MyPayslip({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSchoolArea("my-pay");
  await requireFeature(user.schoolId, "payroll");
  if (!z.uuid().safeParse(id).success) notFound();
  const db = createAdminClient();
  const { data: me } = await db.from("users").select("staff_id").eq("id", user.id).maybeSingle();
  const v = me?.staff_id ? await payslipForLine(db, user.schoolId, id) : null;
  if (!v || v.line.staff_id !== me?.staff_id || (v.status !== "approved" && v.status !== "paid")) notFound();
  const [brand, { data: school }] = await Promise.all([brandById(user.schoolId), db.from("schools").select("address").eq("id", user.schoolId).single()]);
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href="/my-pay" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> My payslips</Link>
        <PrintButton />
      </div>
      <div className="mx-auto max-w-3xl"><Payslip v={v} brand={brand} address={(school?.address as string) ?? null} /></div>
    </>
  );
}
