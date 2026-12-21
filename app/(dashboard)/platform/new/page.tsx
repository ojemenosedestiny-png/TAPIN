import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireArea } from "@/lib/auth/session";
import { PageHeader } from "@/components/dashboard/page-header";
import { CreateSchoolForm } from "./form";

export const metadata: Metadata = { title: "New school" };

export default async function NewSchoolPage() {
  await requireArea("platform");
  return (
    <>
      <Link href="/platform" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline"><ArrowLeft className="size-4" aria-hidden /> Schools</Link>
      <PageHeader title="New school, organisation or church" description="Everything in one go. Only the name and hours are needed; the rest can wait." />
      <CreateSchoolForm />
    </>
  );
}
