import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { brandById } from "@/lib/brand-server";
import { payslipByToken } from "@/lib/payroll-server";
import { BrandStyle } from "@/components/brand/school-brand";
import { Payslip } from "@/components/payroll/payslip";
import { Skeleton } from "@/components/ui/skeleton";
import { PrintButton } from "@/app/(dashboard)/reports/print-button";

export const metadata: Metadata = { title: "Your payslip", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = Promise<{ token: string }>;

/** A staff member's payslip from the private link in their WhatsApp. It opens only that one payslip, for 30 days. */
async function Slip({ params }: { params: Params }) {
  await connection();
  const { token } = await params;
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!(await checkRateLimitShared(`payslip:${ip}`, { max: 120, windowMs: 60 * 60_000 })).ok) return <Gone title="Too many tries" body="Please wait a while and open the link again." />;
  const db = createAdminClient();
  const r = await payslipByToken(db, token);
  if (!r.ok) {
    return r.why === "expired"
      ? <Gone title="This link has expired" body="Payslip links work for 30 days. Ask the school's accountant for a copy, or log in to TapIn to see your payslips." />
      : <Gone title="Payslip not found" body="Check you opened the whole link from your WhatsApp message." />;
  }
  const [brand, { data: school }] = await Promise.all([brandById(r.view.schoolId), db.from("schools").select("address").eq("id", r.view.schoolId).single()]);
  return (
    <>
      <BrandStyle brand={brand} />
      <div className="mb-4 flex justify-end print:hidden"><PrintButton /></div>
      <Payslip v={r.view} brand={brand} address={(school?.address as string) ?? null} />
    </>
  );
}

function Gone({ title, body }: { title: string; body: string }) {
  return (
    <div className="surface mx-auto max-w-md rounded-2xl p-8 text-center">
      <h1 className="font-heading text-xl font-semibold text-ink">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{body}</p>
    </div>
  );
}

export default function PayslipPage({ params }: { params: Params }) {
  return (
    <main id="main" className="min-h-dvh bg-background px-4 py-8 sm:py-12 print:p-0">
      <div className="mx-auto max-w-3xl">
        <Suspense fallback={<Skeleton className="h-[520px] w-full rounded-2xl" />}><Slip params={params} /></Suspense>
      </div>
    </main>
  );
}
