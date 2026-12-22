import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Award, ChevronRight, Settings } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { teachRights } from "@/lib/teach-server";
import { CLASS_STATUS_LABEL, CLASS_TONE } from "@/lib/results";
import { classesOverview, mySheets, pickTerm, resultTerms, todayIn } from "@/lib/results-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TermPicker } from "@/components/results/term-picker";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Results" };

const SHEET_TONE = { none: "text-muted-foreground", draft: "bg-muted text-ink", submitted: "bg-emerald-100 text-emerald-900" } as const;
const SHEET_TEXT = { none: "Not started", draft: "Draft", submitted: "Submitted" } as const;

export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ term?: string }> }) {
  const sp = await searchParams;
  const user = await requireSchoolArea("results");
  await requireFeature(user.schoolId, "results");
  const db = createAdminClient();
  const admin = isAdminRole(user.role);
  const [{ data: school }, rights, terms] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(), teachRights(db, user), resultTerms(db, user.schoolId),
  ]);
  const today = todayIn(school?.timezone ?? "Africa/Lagos");
  const term = pickTerm(terms, today, sp.term);

  if (!term) {
    return (
      <>
        <PageHeader title="Results" description="Score sheets, report cards and publishing." />
        <EmptyState icon={<Award className="size-5" />} title="Add your terms first"
          body={admin ? "Results are kept by term. Add this session's terms (names and dates), then come back to start the score sheets." : "Results are kept by term. Ask an admin to add this session's terms."}
          action={admin ? <Button asChild><Link href="/scheme/terms">Add terms</Link></Button> : undefined} />
      </>
    );
  }

  const [sheets, classes] = await Promise.all([
    mySheets(db, user.schoolId, rights, term.id),
    admin || rights.ownClasses.size ? classesOverview(db, user.schoolId, term.id, admin ? null : [...rights.ownClasses]) : Promise.resolve([]),
  ]);
  const toDo = sheets.filter((s) => s.status !== "submitted" && s.classStatus !== "published").length;

  return (
    <>
      <PageHeader title="Results" description={`${term.name}${toDo ? ` · ${toDo} score sheet${toDo === 1 ? "" : "s"} to finish` : ""}`}>
        <div className="flex flex-wrap items-center gap-2">
          <Suspense><TermPicker terms={terms} value={term.id} /></Suspense>
          {admin && <Button asChild variant="outline"><Link href="/results/settings"><Settings className="size-4" aria-hidden /> Settings</Link></Button>}
        </div>
      </PageHeader>

      {classes.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-3 font-heading text-lg font-semibold text-ink">{admin ? "Classes" : "My class"}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {classes.map((c) => (
              <li key={c.id}>
                <Link href={`/results/class/${c.id}?term=${term.id}`} className="surface flex h-full flex-col gap-3 rounded-xl p-4 transition-colors hover:bg-muted/40">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-ink">{c.name}</span>
                    <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", CLASS_TONE[c.status])}>{CLASS_STATUS_LABEL[c.status]}</span>
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {c.sheets ? `${c.submitted} of ${c.sheets} subject${c.sheets === 1 ? "" : "s"} submitted` : "No scores entered yet"} · {c.students} students
                  </span>
                  {c.sheets > 0 && (
                    <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                      <span className="block h-full rounded-full bg-brand" style={{ width: `${Math.round((c.submitted / c.sheets) * 100)}%` }} />
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="mb-3 font-heading text-lg font-semibold text-ink">{admin ? "Score sheets" : "My score sheets"}</h2>
        {sheets.length === 0 ? (
          <p className="surface rounded-xl p-5 text-sm text-muted-foreground">
            {admin ? "No subjects found for any class. Subjects come from who teaches each class (Lessons) and the timetable." : "You aren't down to teach any class yet. Ask an admin to add you to your classes and subjects."}
          </p>
        ) : (
          <ul className="surface divide-y divide-border rounded-xl">
            {sheets.map((s) => (
              <li key={`${s.classId}:${s.subjectId}`}>
                <Link href={`/results/sheet?term=${term.id}&class=${s.classId}&subject=${s.subjectId}`} className="flex items-center gap-3 p-4 hover:bg-muted/40">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-ink">{s.subject}</span>
                    <span className="block text-sm text-muted-foreground">{s.className} · {s.entered} of {s.students} entered</span>
                  </span>
                  {s.classStatus === "published"
                    ? <Badge className="bg-emerald-100 text-emerald-900 hover:bg-emerald-100">Published</Badge>
                    : <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", SHEET_TONE[s.status])}>{SHEET_TEXT[s.status]}</span>}
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
