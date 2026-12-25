import type { Metadata } from "next";
import Link from "next/link";
import { CalendarRange, ChevronRight, NotebookPen, Upload } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { STATUS_LABEL, termWeek, weeksInTerm, type SchemeStatus, type Term } from "@/lib/scheme";
import { canEditScheme, schemeRights } from "@/lib/scheme-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StartSchemeForm } from "./forms";

export const metadata: Metadata = { title: "Scheme of work" };

type TermRow = Term & { id: string; name: string };

export default async function SchemePage({ searchParams }: { searchParams: Promise<{ term?: string }> }) {
  const user = await requireSchoolArea("scheme");
  await requireFeature(user.schoolId, "scheme_of_work");
  const db = createAdminClient();
  const [{ data: termRows }, { data: school }, rights] = await Promise.all([
    db.from("academic_terms").select("id, name, starts_on, ends_on, break_starts, break_ends").eq("school_id", user.schoolId).order("starts_on", { ascending: false }),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    schemeRights(db, user),
  ]);
  const terms = (termRows ?? []) as TermRow[];
  const admin = isAdminRole(user.role);

  if (!terms.length) {
    return (
      <>
        <PageHeader title="Scheme of work" description="Each class and subject's topics, objectives, lesson notes and resources, week by week." />
        <EmptyState icon={<CalendarRange className="size-6" />} title="Add the term dates first"
          body={admin ? "Weeks are counted from the day the term starts, so the board always opens the right week." : "Ask your school's admin to add this term's dates. Then you can write your scheme of work."}
          action={admin ? <Button asChild><Link href="/scheme/terms">Add a term</Link></Button> : undefined} />
      </>
    );
  }

  const today = localDate(new Date(), school?.timezone ?? "Africa/Lagos");
  const { term: wanted } = await searchParams;
  const term = terms.find((t) => t.id === wanted) ?? terms.find((t) => t.starts_on <= today && t.ends_on >= today) ?? terms.find((t) => t.starts_on > today) ?? terms[0];
  const weekNow = termWeek(term, today);
  const totalWeeks = weeksInTerm(term);

  const [{ data: schemeRows }, { data: classes }, { data: subjects }] = await Promise.all([
    db.from("schemes").select("id, class_id, subject_id, status, updated_at, scheme_weeks(count)").eq("term_id", term.id).eq("school_id", user.schoolId),
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name"),
    db.from("subjects").select("id, name").eq("school_id", user.schoolId).order("name"),
  ]);
  const className = new Map((classes ?? []).map((c) => [c.id as string, c.name as string]));
  const subjectName = new Map((subjects ?? []).map((s) => [s.id as string, s.name as string]));
  const schemes = (schemeRows ?? [])
    .map((s) => ({
      id: s.id as string, classId: s.class_id as string, subjectId: s.subject_id as string, status: s.status as SchemeStatus,
      weeks: ((s.scheme_weeks as unknown as { count: number }[] | null)?.[0]?.count) ?? 0,
      mine: canEditScheme(rights, s.class_id as string, s.subject_id as string),
    }))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || (className.get(a.classId) ?? "").localeCompare(className.get(b.classId) ?? "") || (subjectName.get(a.subjectId) ?? "").localeCompare(subjectName.get(b.subjectId) ?? ""));

  // What this person can start a scheme for.
  const pairs = (classes ?? []).flatMap((c) => (subjects ?? []).filter((s) => canEditScheme(rights, c.id as string, s.id as string)).map((s) => ({ classId: c.id as string, subjectId: s.id as string })));
  const waiting = rights.approver ? schemes.filter((s) => s.status === "submitted").length : 0;

  return (
    <>
      <PageHeader title="Scheme of work" description={`${term.name}${weekNow ? ` · this is week ${weekNow} of ${totalWeeks}` : ""}`}>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link href="/documents?kind=scheme"><Upload className="size-4" aria-hidden /> Upload as PDF or photo</Link></Button>
          {admin && <Button asChild variant="outline"><Link href="/scheme/terms"><CalendarRange className="size-4" aria-hidden /> Terms</Link></Button>}
        </div>
      </PageHeader>

      {terms.length > 1 && (
        <nav aria-label="Terms" className="mb-6 flex flex-wrap gap-2">
          {terms.slice(0, 6).map((t) => (
            <Link key={t.id} href={`/scheme?term=${t.id}`} aria-current={t.id === term.id ? "page" : undefined}
              className={`rounded-full border px-3 py-1 text-sm ${t.id === term.id ? "border-brand bg-accent font-medium text-ink" : "border-border text-muted-foreground hover:bg-muted/60"}`}>
              {t.name}
            </Link>
          ))}
        </nav>
      )}

      {waiting > 0 && (
        <p className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {waiting} scheme{waiting === 1 ? " is" : "s are"} waiting for your approval.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <section aria-labelledby="schemes-h" className="surface rounded-xl">
          <h2 id="schemes-h" className="sr-only">Schemes this term</h2>
          {schemes.length === 0 ? (
            <div className="p-6">
              <EmptyState icon={<NotebookPen className="size-6" />} title="No schemes for this term yet"
                body={pairs.length ? "Start one for a class and subject. You can type each week, upload the whole term from a spreadsheet, or copy last term's." : "Ask your admin to set which classes and subjects you teach (Lessons → Setup)."} />
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {schemes.map((s) => (
                <li key={s.id}>
                  <Link href={`/scheme/${s.id}`} className="flex items-center gap-4 px-5 py-4 hover:bg-muted/40">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-ink">{className.get(s.classId) ?? "Class"} · {subjectName.get(s.subjectId) ?? "Subject"}</p>
                      <p className="text-sm text-muted-foreground">{s.weeks} of {totalWeeks} weeks written{!s.mine ? " · view only" : ""}</p>
                    </div>
                    <Badge variant={s.status === "approved" ? "default" : "secondary"}>{STATUS_LABEL[s.status]}</Badge>
                    <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        {pairs.length > 0 && (
          <aside className="surface h-fit rounded-xl p-5">
            <h2 className="mb-1 font-semibold text-ink">Start a scheme</h2>
            <p className="mb-4 text-sm text-muted-foreground">For {term.name}.</p>
            <StartSchemeForm termId={term.id}
              classes={(classes ?? []).filter((c) => pairs.some((p) => p.classId === c.id)).map((c) => ({ id: c.id as string, name: c.name as string }))}
              subjects={(subjects ?? []).map((s) => ({ id: s.id as string, name: s.name as string }))}
              pairs={pairs} />
          </aside>
        )}
      </div>
    </>
  );
}
