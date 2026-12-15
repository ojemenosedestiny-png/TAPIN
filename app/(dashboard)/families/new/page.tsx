import type { Metadata } from "next";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { PageHeader } from "@/components/dashboard/page-header";
import { FamilyForm } from "@/components/church/family-form";
import { createFamily } from "../actions";

export const metadata: Metadata = { title: "Register a family" };

export default async function NewFamilyPage() {
  const user = await requireSchoolArea("families");
  await requireFeature(user.schoolId, "church_checkin");
  return (
    <>
      <PageHeader title="Register a family" description="Once only. You can give each parent their family card on the next page." />
      <div className="max-w-2xl"><FamilyForm action={createFamily} submitLabel="Register family" /></div>
    </>
  );
}
