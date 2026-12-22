import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { addDays } from "@/lib/lesson-loop";
import { canSeeClass } from "@/lib/assignments";
import { subjectsFor, teachRights } from "@/lib/teach-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { AssignmentForm } from "./form";

export const metadata: Metadata = { title: "Set an assignment" };

export default async function NewAssignmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSchoolArea("teach");
  await requireFeature(user.schoolId, "teacher_portal");
  const db = createAdminClient();
  const rights = await teachRights(db, user);
  if (!/^[0-9a-f-]{36}$/i.test(id) || !canSeeClass(rights, id)) notFound();
  const [{ data: cls }, { data: school }, subjects] = await Promise.all([
    db.from("classes").select("id, name").eq("id", id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    subjectsFor(db, user.schoolId, rights, id),
  ]);
  if (!cls) notFound();
  const today = localDate(new Date(), school?.timezone ?? "Africa/Lagos");
  return (
    <>
      <Link href={`/teach/class/${id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> {cls.name as string}</Link>
      <PageHeader title="Set an assignment" description={`For ${cls.name as string}. Students see it in their portal straight away, and parents see it on their child's page.`} />
      <section className="surface max-w-2xl rounded-xl p-5">
        {subjects.length === 0
          ? <p className="text-sm text-muted-foreground">You don&apos;t have a subject in this class yet. Ask the school office to add one for you in Staff.</p>
          : <AssignmentForm classId={id} subjects={subjects} today={today} defaultDue={addDays(today, 7)} />}
      </section>
    </>
  );
}
