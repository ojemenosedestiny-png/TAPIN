import type { Metadata } from "next";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { PageHeader } from "@/components/dashboard/page-header";
import { IncidentForm } from "./form";

export const metadata: Metadata = { title: "Report an incident" };

/** For any teacher or admin. The report goes to the safety leads; nobody else sees it, including the reporter afterwards. */
export default async function IncidentReportPage() {
  const user = await requireSchoolArea("incident-report");
  await requireFeature(user.schoolId, "child_safety");
  // Names and classes only, to pick the children.
  const { data } = await createAdminClient().from("students").select("id, first_name, last_name, classes(name)").eq("school_id", user.schoolId).eq("status", "active").order("first_name").limit(5000);
  const kids = (data ?? []).map((s) => ({ id: s.id as string, label: `${s.first_name} ${s.last_name}`, className: (s.classes as unknown as { name: string } | null)?.name ?? "No class" }))
    .sort((a, b) => a.className.localeCompare(b.className) || a.label.localeCompare(b.label));
  return (
    <>
      <PageHeader title="Report an incident" description="A fight, name-calling, leaving someone out, something online or someone's things. It goes to the school's safety leads, who look into it and decide what parents are told. Describe what you saw; don't use labels like 'bullying'." />
      <div className="surface max-w-3xl rounded-xl p-6 shadow-sm"><IncidentForm kids={kids} /></div>
    </>
  );
}
