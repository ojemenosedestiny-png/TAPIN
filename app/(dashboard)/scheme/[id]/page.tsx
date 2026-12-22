import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileText, Link2, RotateCcw } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { STATUS_LABEL, termWeek, weekStarts, weeksInTerm, type Term } from "@/lib/scheme";
import { canEditScheme, resourceLinks, schemeById, schemeRights, todaysLesson } from "@/lib/scheme-server";
import { quizAiReady, quizOn } from "@/lib/quiz-server";
import type { Question } from "@/lib/quiz";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { AddLinkForm, CopySchemeForm, ImportWeeksForm, ResourceRemove, StatusButtons, UploadResource, WeekForm } from "../forms";
import { clearWeek, deleteScheme } from "../actions";
import { QuestionBank } from "../question-bank";

export const metadata: Metadata = { title: "Scheme of work" };

type Resource = { id: string; kind: "file" | "link"; title: string; url: string | null; path: string | null; mime: string | null; sort: number };
type Week = { id: string; week_no: number; topic: string; objectives: string[]; notes: string; scheme_resources: Resource[] };

const short = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export default async function SchemeDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ date?: string }> }) {
  const user = await requireSchoolArea("scheme");
  await requireFeature(user.schoolId, "scheme_of_work");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = createAdminClient();
  const scheme = await schemeById(db, user.schoolId, id);
  if (!scheme) notFound();

  const [rights, { data: term }, { data: cls }, { data: subject }, { data: weekRows }, { data: school }, { data: classes }, { data: terms }] = await Promise.all([
    schemeRights(db, user),
    db.from("academic_terms").select("id, name, starts_on, ends_on, break_starts, break_ends").eq("id", scheme.term_id).single(),
    db.from("classes").select("name").eq("id", scheme.class_id).single(),
    db.from("subjects").select("name").eq("id", scheme.subject_id).single(),
    db.from("scheme_weeks").select("id, week_no, topic, objectives, notes, scheme_resources(id, kind, title, url, path, mime, sort)").eq("scheme_id", id).order("week_no"),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name"),
    db.from("academic_terms").select("id, name, starts_on").eq("school_id", user.schoolId).order("starts_on", { ascending: false }),
  ]);
  if (!term) notFound();
  const t = term as Term & { id: string; name: string };
  const canEdit = canEditScheme(rights, scheme.class_id, scheme.subject_id);
  const weeks = (weekRows ?? []) as unknown as Week[];
  const byNo = new Map(weeks.map((w) => [w.week_no, w]));
  const total = Math.max(weeksInTerm(t), ...weeks.map((w) => w.week_no));
  const today = localDate(new Date(), school?.timezone ?? "Africa/Lagos");
  const weekNow = termWeek(t, today);

  const quiz = await quizOn(db, user.schoolId);
  const { data: qRows } = quiz && weeks.length
    ? await db.from("quiz_questions").select("id, week_id, kind, body, options, answer, explanation, image_path, status, source")
      .eq("school_id", user.schoolId).in("week_id", weeks.map((w) => w.id)).order("created_at")
    : { data: [] };
  const questions = (qRows ?? []) as (Question & { week_id: string })[];
  const links = await resourceLinks(db, user.schoolId, [
    ...weeks.flatMap((w) => w.scheme_resources.filter((r) => r.kind === "file" && r.path).map((r) => r.path!)),
    ...questions.flatMap((q) => (q.image_path ? [q.image_path] : [])),
  ]);
  const qImages = new Map(questions.flatMap((q) => (q.image_path && links.get(q.image_path) ? [[q.id, links.get(q.image_path)!] as const] : [])));
  const aiReady = quizAiReady();
  const { date: asked } = await searchParams;
  const previewDate = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : today;
  const preview = await todaysLesson(db, scheme.class_id, scheme.subject_id, previewDate);

  // Copying: to another class this term, or from this subject in another class or term.
  const copyClasses = (classes ?? []).filter((c) => c.id !== scheme.class_id && canEditScheme(rights, c.id as string, scheme.subject_id)).map((c) => ({ id: c.id as string, name: c.name as string }));
  const { data: sources } = await db.from("schemes").select("id, term_id, class_id").eq("school_id", user.schoolId).eq("subject_id", scheme.subject_id).neq("id", id);
  const className = new Map((classes ?? []).map((c) => [c.id as string, c.name as string]));
  const termName = new Map((terms ?? []).map((x) => [x.id as string, x.name as string]));
  const fromOptions = (sources ?? []).map((s) => ({ id: s.id as string, label: `${className.get(s.class_id as string) ?? "Class"} · ${termName.get(s.term_id as string) ?? "Term"}` }));
  const title = `${cls?.name ?? "Class"} · ${subject?.name ?? "Subject"}`;

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2 -ml-2"><Link href={`/scheme?term=${t.id}`}><ArrowLeft className="size-4" aria-hidden /> Scheme of work</Link></Button>
      <PageHeader title={title} description={`${t.name} · ${weeks.length} of ${weeksInTerm(t)} weeks written`}>
        <Badge variant={scheme.status === "approved" ? "default" : "secondary"}>{STATUS_LABEL[scheme.status]}</Badge>
      </PageHeader>

      {canEdit && (
        <div className="mb-6 flex flex-wrap items-center gap-2">
          <StatusButtons id={id} status={scheme.status} approver={rights.approver} />
          <ConfirmDelete action={deleteScheme} id={id} label="Delete scheme" title={`Delete ${title}?`} afterHref="/scheme"
            body="All its weeks, notes, files and links go. Lessons already taught keep their record." />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <section aria-label="Weeks" className="space-y-3">
          {Array.from({ length: total }, (_, i) => i + 1).map((n) => {
            const w = byNo.get(n);
            const starts = weekStarts(t, n);
            return (
              <details key={n} open={n === weekNow} className="surface group rounded-xl">
                <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4">
                  <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold ${n === weekNow ? "bg-brand text-white" : "bg-muted text-ink"}`}>{n}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">{w?.topic ?? <span className="text-muted-foreground">No topic yet</span>}</span>
                    <span className="block text-xs text-muted-foreground">
                      Week {n}{starts ? ` · from ${short(starts)}` : ""}{n === weekNow ? " · this week" : ""}
                      {w && w.scheme_resources.length ? ` · ${w.scheme_resources.length} resource${w.scheme_resources.length === 1 ? "" : "s"}` : ""}
                    </span>
                  </span>
                </summary>
                <div className="space-y-5 border-t border-border px-5 py-5">
                  {canEdit ? (
                    <WeekForm schemeId={id} weekNo={n} topic={w?.topic ?? ""} objectives={(w?.objectives ?? []).join("\n")} notes={w?.notes ?? ""} />
                  ) : w ? (
                    <div className="space-y-3 text-sm">
                      {w.objectives.length > 0 && <ul className="list-disc space-y-1 pl-5">{w.objectives.map((o, i) => <li key={i}>{o}</li>)}</ul>}
                      {w.notes && <p className="whitespace-pre-wrap text-ink">{w.notes}</p>}
                    </div>
                  ) : <p className="text-sm text-muted-foreground">Nothing written for this week yet.</p>}

                  {w && (
                    <div className="space-y-3">
                      <h3 className="text-sm font-medium text-ink">Files and links</h3>
                      {w.scheme_resources.length > 0 && (
                        <ul className="divide-y divide-border rounded-lg border border-border">
                          {[...w.scheme_resources].sort((a, b) => a.sort - b.sort).map((r) => {
                            const href = r.kind === "link" ? r.url : r.path ? links.get(r.path) : null;
                            return (
                              <li key={r.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                                {r.kind === "link" ? <Link2 className="size-4 text-muted-foreground" aria-hidden /> : <FileText className="size-4 text-muted-foreground" aria-hidden />}
                                {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-brand underline-offset-2 hover:underline">{r.title}</a>
                                  : <span className="min-w-0 flex-1 truncate">{r.title}</span>}
                                {canEdit && <ResourceRemove id={r.id} title={r.title} />}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {canEdit && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <UploadResource weekId={w.id} />
                          <AddLinkForm weekId={w.id} />
                        </div>
                      )}
                      {quiz && (
                        <QuestionBank weekId={w.id} questions={questions.filter((q) => q.week_id === w.id)} images={qImages} canEdit={canEdit} aiReady={aiReady} />
                      )}
                      {canEdit && (
                        <ConfirmDelete action={clearWeek} id={w.id} label={`Clear week ${n}`} title={`Clear week ${n}?`}
                          body="Its topic, objectives, notes, files and links are removed." />
                      )}
                    </div>
                  )}
                </div>
              </details>
            );
          })}
        </section>

        <aside className="space-y-6">
          <section className="surface rounded-xl p-5" aria-labelledby="today-h">
            <h2 id="today-h" className="font-semibold text-ink">What the board will open</h2>
            <form className="mt-3 flex items-end gap-2" method="get">
              <label className="flex-1 text-xs text-muted-foreground">On
                <input type="date" name="date" defaultValue={previewDate} className="mt-1 h-9 w-full rounded-md border border-input bg-card px-2 text-sm text-ink" />
              </label>
              <Button type="submit" size="sm" variant="outline">Show</Button>
            </form>
            <div className="mt-4 text-sm">
              {!preview ? <p className="text-muted-foreground">Couldn&apos;t check just now.</p>
                : preview.reason === "no_term" ? <p className="text-muted-foreground">That day isn&apos;t in a term.</p>
                : preview.reason === "break" ? <p className="text-muted-foreground">That day is in the mid-term break.</p>
                : preview.reason === "no_scheme" ? <p className="text-muted-foreground">That day is in {preview.term_name}, which has no scheme for this class and subject yet.</p>
                : preview.reason === "off" ? <p className="text-muted-foreground">The scheme of work isn&apos;t on for your school.</p>
                : preview.reason === "no_week" ? <p className="text-muted-foreground">Week {preview.week_no} has no topic yet.</p>
                : (
                  <div className="space-y-2">
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">{preview.term_name} · week {preview.week_no}</p>
                    {preview.carried_forward && (
                      <p className="flex items-center gap-1.5 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">
                        <RotateCcw className="size-3.5" aria-hidden /> Carried forward from week {preview.lesson_week_no}: not finished yet
                      </p>
                    )}
                    <p className="text-base font-semibold text-ink">{preview.topic}</p>
                    {!!preview.objectives?.length && <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">{preview.objectives.map((o, i) => <li key={i}>{o}</li>)}</ul>}
                    <p className="text-xs text-muted-foreground">{preview.resources?.length ?? 0} files and links{preview.status !== "approved" ? " · not approved yet: shown as Draft" : ""}</p>
                  </div>
                )}
            </div>
          </section>

          {canEdit && (
            <section className="surface space-y-4 rounded-xl p-5">
              <h2 className="font-semibold text-ink">Fill it faster</h2>
              <details>
                <summary className="cursor-pointer text-sm font-medium text-brand">Upload the whole term</summary>
                <div className="mt-3"><ImportWeeksForm schemeId={id} /></div>
              </details>
              {fromOptions.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-brand">Copy from another class or term</summary>
                  <div className="mt-3"><CopySchemeForm mode="from" termId={t.id} classId={scheme.class_id} sources={fromOptions} /></div>
                </details>
              )}
              {copyClasses.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-brand">Copy to another class</summary>
                  <div className="mt-3"><CopySchemeForm mode="to" termId={t.id} sourceId={id} classes={copyClasses} /></div>
                </details>
              )}
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
