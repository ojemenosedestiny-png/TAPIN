import type { Metadata } from "next";
import Link from "next/link";
import { FileText } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { teachRights, myClasses } from "@/lib/teach-server";
import { DOC_KINDS, KIND_LABEL, canRemoveDoc, isDocKind } from "@/lib/class-documents";
import { schoolDocuments } from "@/lib/class-documents-server";
import { PageHeader, EmptyState } from "@/components/dashboard/page-header";
import { DocumentList } from "@/components/documents/document-list";
import { cn } from "@/lib/utils";
import { RemoveDocument, UploadDocument } from "./forms";

export const metadata: Metadata = { title: "Documents" };

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<{ class?: string; kind?: string }> }) {
  const user = await requireSchoolArea("documents");
  await requireFeature(user.schoolId, "teacher_portal");
  const sp = await searchParams;
  const db = createAdminClient();
  const rights = await teachRights(db, user);
  const [{ data: allClasses }, { data: subjects }, { data: terms }, { data: school }, mine] = await Promise.all([
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name"),
    db.from("subjects").select("id, name").eq("school_id", user.schoolId).order("name"),
    db.from("academic_terms").select("id, name").eq("school_id", user.schoolId).order("starts_on", { ascending: false }).limit(12),
    db.from("schools").select("timezone").eq("id", user.schoolId).maybeSingle(),
    myClasses(db, user.schoolId, rights),
  ]);
  const classes = (allClasses ?? []) as { id: string; name: string }[];
  const classFilter = classes.find((c) => c.id === sp.class)?.id ?? null;
  const kindFilter = isDocKind(sp.kind) ? sp.kind : null;
  const docs = await schoolDocuments(db, user.schoolId, { classId: classFilter, kind: kindFilter });
  const tz = (school?.timezone as string | undefined) ?? "Africa/Lagos";
  // Teachers upload for the classes they teach; admins for every class or the whole school.
  const uploadClasses = rights.admin ? classes : mine.map((c) => ({ id: c.id, name: c.name }));
  const href = (o: { class?: string | null; kind?: string | null }) => {
    const q = new URLSearchParams();
    const c = o.class === undefined ? classFilter : o.class;
    const k = o.kind === undefined ? kindFilter : o.kind;
    if (c) q.set("class", c);
    if (k) q.set("kind", k);
    const s = q.toString();
    return s ? `/documents?${s}` : "/documents";
  };

  return (
    <div className="space-y-8">
      <PageHeader title="Documents" description="Timetables, schemes of work and other documents as PDFs or photos. Students and parents of the class see them in their portals." />

      <section className="surface rounded-xl p-5 sm:p-6" aria-labelledby="upload-h">
        <h2 id="upload-h" className="mb-4 font-heading text-lg font-semibold text-ink">Upload a document</h2>
        <UploadDocument classes={uploadClasses} subjects={(subjects ?? []) as { id: string; name: string }[]} terms={(terms ?? []) as { id: string; name: string }[]}
          wholeSchool={rights.admin} defaultClass={classFilter && uploadClasses.some((c) => c.id === classFilter) ? classFilter : undefined}
          defaultKind={kindFilter ?? undefined} />
      </section>

      <section aria-labelledby="list-h" className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <h2 id="list-h" className="font-heading text-lg font-semibold text-ink">Uploaded</h2>
          <form className="flex flex-wrap gap-2" action="/documents">
            <label className="sr-only" htmlFor="f-class">Class</label>
            <select id="f-class" name="class" defaultValue={classFilter ?? ""} className="h-9 rounded-md border border-input bg-card px-3 text-sm">
              <option value="">All classes</option>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {kindFilter && <input type="hidden" name="kind" value={kindFilter} />}
            <button type="submit" className="h-9 rounded-md border border-input bg-card px-3 text-sm font-medium hover:bg-muted">Show</button>
          </form>
        </div>
        <nav aria-label="Kind of document" className="flex flex-wrap gap-1.5">
          {[null, ...DOC_KINDS].map((k) => (
            <Link key={k ?? "all"} href={href({ kind: k })} aria-current={kindFilter === k ? "page" : undefined}
              className={cn("rounded-full px-3 py-1 text-sm font-medium ring-1 ring-border", kindFilter === k ? "bg-ink text-white ring-ink" : "bg-card text-muted-foreground hover:text-ink")}>
              {k ? KIND_LABEL[k] : "All"}
            </Link>
          ))}
        </nav>
        {docs.length
          ? <DocumentList docs={docs} tz={tz} showUploader action={(d) => canRemoveDoc(rights, d, user.id) ? <RemoveDocument id={d.id} title={d.title} /> : null} />
          : <EmptyState icon={<FileText className="size-6" />} title="No documents yet" body="Upload a timetable or scheme of work as a PDF, or a clear photo of the printed copy." />}
      </section>
    </div>
  );
}
