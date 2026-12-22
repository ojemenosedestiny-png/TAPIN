import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { resultSettings } from "@/lib/results-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { SettingsForm } from "./form";

export const metadata: Metadata = { title: "Results settings" };

export default async function ResultsSettingsPage() {
  const user = await requireSchoolArea("results");
  await requireFeature(user.schoolId, "results");
  if (!isAdminRole(user.role)) notFound();
  const settings = await resultSettings(createAdminClient(), user.schoolId);
  return (
    <div className="max-w-3xl">
      <Link href="/results" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Results</Link>
      <PageHeader title="Results settings" description="How scores add up, the grade scale, and what the report card shows." />
      <SettingsForm initial={settings} />
    </div>
  );
}
