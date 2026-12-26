import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { canAccessAs } from "@/lib/auth/roles";
import { schoolHas } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { mondayOf } from "@/lib/lesson-loop";
import { KIND_LABEL } from "@/lib/class-documents";
import { readingReady } from "@/lib/doc-reading-server";
import { canEditScheme, schemeRights } from "@/lib/scheme-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { ReadScheme, ReadTimetable } from "./read-flow";

export const metadata: Metadata = { title: "Read a document" };
/** Reading a long scan can take a minute; this covers the page's server actions. */
export const maxDuration = 120;

const nice = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export default async function ReadDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSchoolArea("documents");
  await requireFeature(user.schoolId, "teacher_portal");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = createAdminClient();
  const { data: doc } = await db.from("class_documents")
    .select("id, kind, title, class_id, subject_id, term_id, classes(name), subjects(name)")
    .eq("id", id).eq("school_id", user.schoolId).maybeSingle();
  if (!doc) notFound();
  const className = (doc.classes as unknown as { name: string } | null)?.name ?? "";
  const subjectName = (doc.subjects as unknown as { name: string } | null)?.name ?? "";

  const back = (
    <Button asChild variant="outline"><Link href="/documents"><ChevronLeft className="size-4" aria-hidden /> Documents</Link></Button>
  );
  const shell = (body: React.ReactNode) => (
    <>
      <PageHeader title={`Read “${doc.title}”`} description={`${KIND_LABEL[doc.kind as keyof typeof KIND_LABEL] ?? "Document"}${className ? ` · ${className}` : ""}${subjectName ? ` · ${subjectName}` : ""}`}>{back}</PageHeader>
      <div className="max-w-3xl">{body}</div>
    </>
  );
  const note = (text: string) => shell(<p className="surface rounded-xl p-6 text-sm text-muted-foreground">{text}</p>);

  if (!readingReady()) return note("Reading documents isn't set up yet. Fill the timetable or scheme by hand, or from Excel.");

  if (doc.kind === "timetable" && doc.class_id) {
    if (!canAccessAs(user.role, "timetable", user.schoolKind) || !(await schoolHas(db, user.schoolId, "lesson_loop"))) {
      return note("Only the people who run the timetable can read a timetable into it.");
    }
    const [{ data: school }, { data: subjects }] = await Promise.all([
      db.from("schools").select("timezone").eq("id", user.schoolId).maybeSingle(),
      db.from("subjects").select("id, name").eq("school_id", user.schoolId).order("name"),
    ]);
    const week = mondayOf(localDate(new Date(), (school?.timezone as string | undefined) ?? "Africa/Lagos"));
    return shell(
      <ReadTimetable docId={doc.id as string} classId={doc.class_id as string} className={className} week={week} weekLabel={nice(week)}
        subjects={(subjects ?? []) as { id: string; name: string }[]} />,
    );
  }

  if (doc.kind === "scheme" && doc.class_id && doc.subject_id) {
    if (!(await schoolHas(db, user.schoolId, "scheme_of_work")) || !canEditScheme(await schemeRights(db, user), doc.class_id as string, doc.subject_id as string)) {
      return note("You can only fill schemes for the classes and subjects you teach.");
    }
    const { data: terms } = await db.from("academic_terms").select("id, name").eq("school_id", user.schoolId).order("starts_on", { ascending: false }).limit(12);
    if (!terms?.length) return note("Add the school's terms on the Scheme of work page first.");
    const term = terms.find((t) => t.id === doc.term_id)?.id ?? terms[0]!.id;
    return shell(
      <ReadScheme docId={doc.id as string} classId={doc.class_id as string} subjectId={doc.subject_id as string} className={className} subjectName={subjectName}
        terms={terms as { id: string; name: string }[]} defaultTerm={term as string} />,
    );
  }

  return note("Only a class timetable, or a scheme of work with its class and subject, can be read.");
}
