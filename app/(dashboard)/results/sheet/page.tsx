import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { canTeach } from "@/lib/assignments";
import { teachRights } from "@/lib/teach-server";
import { classRow, getSheet, resultSettings, sheetRoster } from "@/lib/results-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { ScoreGrid } from "./grid";

export const metadata: Metadata = { title: "Score sheet" };

const q = z.object({ term: z.uuid(), class: z.uuid(), subject: z.uuid() });

export default async function SheetPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const p = q.safeParse(await searchParams);
  if (!p.success) notFound();
  const user = await requireSchoolArea("results");
  await requireFeature(user.schoolId, "results");
  const db = createAdminClient();
  const rights = await teachRights(db, user);
  if (!canTeach(rights, p.data.class, p.data.subject)) notFound();
  const [{ data: term }, { data: cls }, { data: subj }] = await Promise.all([
    db.from("academic_terms").select("id, name").eq("id", p.data.term).eq("school_id", user.schoolId).maybeSingle(),
    db.from("classes").select("id, name").eq("id", p.data.class).eq("school_id", user.schoolId).maybeSingle(),
    db.from("subjects").select("id, name").eq("id", p.data.subject).eq("school_id", user.schoolId).maybeSingle(),
  ]);
  if (!term || !cls || !subj) notFound();
  const [sheet, settings, rc] = await Promise.all([
    getSheet(db, user.schoolId, term.id as string, cls.id as string, subj.id as string), resultSettings(db, user.schoolId), classRow(db, term.id as string, cls.id as string),
  ]);
  let students: { id: string; name: string; admission_no: string | null }[], initial: Record<string, Record<string, number>> = {};
  if (sheet) {
    const r = await sheetRoster(db, sheet);
    students = r.students;
    initial = Object.fromEntries(r.scores);
  } else {
    const { data } = await db.from("students").select("id, first_name, last_name, admission_no").eq("school_id", user.schoolId).eq("class_id", cls.id).eq("status", "active").order("first_name").limit(300);
    students = (data ?? []).map((s) => ({ id: s.id as string, name: `${s.first_name} ${s.last_name}`.trim(), admission_no: (s.admission_no as string) ?? null }));
  }
  // A sheet with no scores yet follows the current settings; once scores are in, it keeps the parts it was started with.
  const parts = sheet && Object.keys(initial).length ? sheet.parts : settings.parts;
  const published = rc?.status === "published";
  const locked = published || sheet?.status === "submitted";
  const lockReason = published ? "Published: the report cards are out, so scores are locked." : sheet?.status === "submitted" ? "Submitted: the scores are locked." : null;
  const full = rights.admin || rights.ownClasses.has(cls.id as string);

  return (
    <>
      <Link href={`/results?term=${term.id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Results</Link>
      <PageHeader title={`${subj.name as string} · ${cls.name as string}`} description={`${term.name as string} score sheet · ${parts.map((x) => `${x.name} ${x.max}`).join(" + ")}`}>
        {full && <Link href={`/results/class/${cls.id}?term=${term.id}`} className="text-sm font-medium text-brand hover:underline">Class results</Link>}
      </PageHeader>
      {students.length === 0
        ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No students in this class yet.</p>
        : <ScoreGrid ids={{ term_id: term.id as string, class_id: cls.id as string, subject_id: subj.id as string }} students={students} parts={parts} initial={initial}
            grades={settings.grades} locked={locked} lockReason={lockReason} canReopen={full} />}
    </>
  );
}
