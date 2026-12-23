import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { admissionSettings } from "@/lib/admissions-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { SettingsForm } from "../forms";

export const metadata: Metadata = { title: "Admission settings" };

export default async function AdmissionSettingsPage() {
  const user = await requireSchoolArea("admissions");
  await requireFeature(user.schoolId, "admissions");
  const db = createAdminClient();
  const [s, { data: classes }] = await Promise.all([
    admissionSettings(db, user.schoolId),
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name"),
  ]);
  return (
    <>
      <Link href="/admissions" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Admissions</Link>
      <PageHeader title="Admission settings" description="The online application form on your TapIn address, and how new children are numbered." />
      <div className="surface max-w-3xl rounded-xl p-5 sm:p-6">
        <SettingsForm classes={(classes ?? []) as { id: string; name: string }[]} s={{
          open: s.open, feeNaira: s.formFeeKobo ? String(s.formFeeKobo / 100) : "0", intro: s.intro ?? "", classIds: s.classIds,
          documents: s.documents, prefix: s.numberPrefix, next: s.nextNumber,
        }} />
      </div>
    </>
  );
}
