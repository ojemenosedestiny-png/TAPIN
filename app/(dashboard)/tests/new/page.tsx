import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { localDate } from "@/lib/time";
import { myClasses, teachRights } from "@/lib/teach-server";
import { resultSettings } from "@/lib/results-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { TestForm } from "../test-form";

export const metadata: Metadata = { title: "New test" };

export default async function NewTestPage() {
  const user = await requireSchoolArea("tests");
  await requireFeature(user.schoolId, "cbt");
  const db = createAdminClient();
  const [rights, { data: school }, { data: allSubjects }, results] = await Promise.all([
    teachRights(db, user), db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    db.from("subjects").select("id, name").eq("school_id", user.schoolId).order("name"), schoolHas(db, user.schoolId, "results"),
  ]);
  const classes = (await myClasses(db, user.schoolId, rights)).map((c) => ({
    id: c.id, name: c.name, subjects: c.subjects === "all" ? ((allSubjects ?? []) as { id: string; name: string }[]) : c.subjects,
  })).filter((c) => c.subjects.length);
  const parts = results ? (await resultSettings(db, user.schoolId)).parts : null;
  const today = localDate(new Date(), school?.timezone ?? "Africa/Lagos");
  return (
    <div className="max-w-3xl">
      <Link href="/tests" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Tests</Link>
      <PageHeader title="New test" description="Set it up, then add questions and publish." />
      {classes.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">You aren&apos;t down to teach any class and subject yet.</p> : (
        <section className="surface rounded-xl p-5">
          <TestForm classes={classes} parts={parts} today={today}
            initial={{ title: "", instructions: "", minutes: 30, open_date: today, open_time: "09:00", close_date: today, close_time: "15:00", question_count: "", show_answers: false, counts_toward: "" }} />
        </section>
      )}
    </div>
  );
}
