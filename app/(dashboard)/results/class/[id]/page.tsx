import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ArrowLeft, CheckCircle2, ChevronRight, Circle, Printer, Send } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { brandById } from "@/lib/brand-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { metaReady, metaTemplateFor } from "@/lib/meta-whatsapp";
import { teachRights } from "@/lib/teach-server";
import { CLASS_STATUS_LABEL, CLASS_TONE } from "@/lib/results";
import { cardViews, classResults, pickTerm, resultTerms, todayIn } from "@/lib/results-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { ReportCard } from "@/components/results/report-card";
import { TermPicker } from "@/components/results/term-picker";
import { cn } from "@/lib/utils";
import { markReadyAction, notifyAction, publishAction, unpublishAction } from "../../actions";
import { ClassInfoForm, CommentsForm } from "./forms";

export const metadata: Metadata = { title: "Class results" };

const TABS = [{ key: "subjects", label: "Subjects" }, { key: "comments", label: "Comments" }, { key: "cards", label: "Report cards" }] as const;
type Tab = (typeof TABS)[number]["key"];

export default async function ClassResultsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ term?: string; tab?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const user = await requireSchoolArea("results");
  await requireFeature(user.schoolId, "results");
  const db = createAdminClient();
  const admin = isAdminRole(user.role);
  const [rights, terms, { data: school }] = await Promise.all([teachRights(db, user), resultTerms(db, user.schoolId), db.from("schools").select("timezone, address").eq("id", user.schoolId).single()]);
  if (!admin && !rights.ownClasses.has(id)) notFound();
  const today = todayIn(school?.timezone ?? "Africa/Lagos");
  const term = pickTerm(terms, today, sp.term);
  if (!term) notFound();
  const r = await classResults(db, user.schoolId, term, id, today);
  if (!r) notFound();
  const tab: Tab = TABS.some((t) => t.key === sp.tab) ? (sp.tab as Tab) : "subjects";
  const status = r.rc?.status ?? "open";
  const published = status === "published";
  const ids = { term_id: term.id, class_id: id };
  const submitted = r.sheets.filter((s) => s.status === "submitted").length;
  const allIn = r.sheets.length > 0 && submitted === r.sheets.length;
  const views = cardViews(r);
  const href = (t: Tab) => `/results/class/${id}?term=${term.id}&tab=${t}`;
  const whatsapp = metaReady() && !!(metaTemplateFor("results_ready") ?? metaTemplateFor("notice"));
  const brand = await brandById(user.schoolId);

  return (
    <>
      <Link href={`/results?term=${term.id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Results</Link>
      <PageHeader title={`${r.className} results`} description={`${term.name} · ${r.students.length} students`}>
        <div className="flex flex-wrap items-center gap-2">
          <Suspense><TermPicker terms={terms} value={term.id} /></Suspense>
          <span className={cn("rounded-full px-3 py-1 text-sm font-medium", CLASS_TONE[status])}>{CLASS_STATUS_LABEL[status]}</span>
        </div>
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="order-2 min-w-0 lg:order-1">
          <nav aria-label="Class results" className="-mx-1 mb-5 flex gap-1 overflow-x-auto border-b border-border px-1">
            {TABS.map((t) => (
              <Link key={t.key} href={href(t.key)} aria-current={tab === t.key ? "page" : undefined}
                className={cn("-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium", tab === t.key ? "border-primary text-ink" : "border-transparent text-muted-foreground hover:text-ink")}>
                {t.label}
              </Link>
            ))}
          </nav>

          {tab === "subjects" && (
            <ul className="surface divide-y divide-border rounded-xl">
              {r.sheets.map((s) => (
                <li key={s.id}>
                  <Link href={`/results/sheet?term=${term.id}&class=${id}&subject=${s.subjectId}`} className="flex items-center gap-3 p-4 hover:bg-muted/40">
                    {s.status === "submitted" ? <CheckCircle2 className="size-5 shrink-0 text-emerald-600" aria-hidden /> : <Circle className="size-5 shrink-0 text-muted-foreground" aria-hidden />}
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-ink">{s.subject}</span>
                      <span className="block text-sm text-muted-foreground">{s.entered} of {r.students.length} scored · {s.status === "submitted" ? "Submitted" : "Draft"}</span>
                    </span>
                    <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              ))}
              {r.missing.map((s) => (
                <li key={s.id}>
                  <Link href={`/results/sheet?term=${term.id}&class=${id}&subject=${s.id}`} className="flex items-center gap-3 p-4 hover:bg-muted/40">
                    <Circle className="size-5 shrink-0 text-muted-foreground/50" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-muted-foreground">{s.name}</span>
                      <span className="block text-sm text-muted-foreground">Not started</span>
                    </span>
                    <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              ))}
              {!r.sheets.length && !r.missing.length && <li className="p-5 text-sm text-muted-foreground">No subjects found for this class. Subjects come from who teaches the class and its timetable.</li>}
            </ul>
          )}

          {tab === "comments" && (
            r.students.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No students in this class.</p> : (
              <CommentsForm ids={ids} admin={admin} locked={published} headTitle={r.settings.headTitle} traits={r.settings.traitsOn ? r.settings.traits : null}
                rows={r.students.map((s) => {
                  const c = r.cards.get(s.id), rep = r.reports.get(s.id);
                  return { id: s.id, name: s.name, average: c?.average ?? null, grade: c?.grade ?? null, teacher: rep?.teacher_comment ?? "", head: rep?.head_comment ?? "", traits: rep?.traits ?? {} };
                })} />
            )
          )}

          {tab === "cards" && (
            views.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">Cards appear here once scores are entered.</p> : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-muted-foreground">{views.length} card{views.length === 1 ? "" : "s"}{published ? "" : " · a preview until published"}</p>
                  <Button asChild variant="outline"><Link href={`/results/class/${id}/print?term=${term.id}`} target="_blank"><Printer className="size-4" aria-hidden /> Print all</Link></Button>
                </div>
                {views.slice(0, 3).map((v) => <ReportCard key={v.studentId} v={v} brand={brand} address={(school?.address as string) ?? null} />)}
                {views.length > 3 && (
                  <ul className="surface divide-y divide-border rounded-xl">
                    {views.slice(3).map((v) => (
                      <li key={v.studentId} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                        <span className="font-medium text-ink">{v.name}</span>
                        <span className="flex items-center gap-3 tabular-nums text-muted-foreground">
                          {v.card.average != null ? `${v.card.average}%` : "—"}
                          <Link href={`/results/class/${id}/print?term=${term.id}&student=${v.studentId}`} target="_blank" className="font-medium text-brand hover:underline">Print</Link>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          )}
        </div>

        <aside className="order-1 space-y-4 lg:order-2">
          <section className="surface space-y-3 rounded-xl p-4">
            <h2 className="font-heading text-base font-semibold text-ink">Publishing</h2>
            <ol className="space-y-2 text-sm">
              <Step done={allIn} text={r.sheets.length ? `${submitted} of ${r.sheets.length} subjects submitted` : "Subject teachers enter scores"} />
              <Step done={status !== "open"} text="Class teacher marks it ready" />
              <Step done={published} text="An admin publishes" />
            </ol>
            {!published && status === "open" && (
              <ConfirmAction action={markReadyAction} fields={{ ...ids, intent: "ready" }} destructive={false} confirmLabel="Mark ready"
                title="Mark this class ready?" description={allIn ? "Comments are done and every subject is in. An admin can then publish." : "Some subjects aren't submitted yet. You can still mark it ready; it can't be published until they are."}
                trigger={<Button className="w-full">Mark ready</Button>} />
            )}
            {!published && status === "ready" && (
              <ConfirmAction action={markReadyAction} fields={{ ...ids, intent: "reopen" }} destructive={false} confirmLabel="Back to collecting"
                title="Back to collecting scores?" description="The class goes back to collecting scores and comments."
                trigger={<Button variant="outline" className="w-full">Not ready yet</Button>} />
            )}
            {admin && !published && (
              <ConfirmAction action={publishAction} fields={ids} destructive={false} confirmLabel="Publish"
                title={`Publish ${r.className}'s report cards?`} description="Parents and students will see them in their portals. Scores and comments lock; you can unpublish to change them."
                trigger={<Button className="w-full" variant={status === "ready" ? "default" : "outline"} disabled={!allIn}>Publish report cards</Button>} />
            )}
            {admin && published && (
              <>
                <ConfirmAction action={notifyAction} fields={ids} destructive={false} confirmLabel="Send on WhatsApp"
                  title="Tell parents on WhatsApp?" description={`Each parent of a child in ${r.className} with a card gets a WhatsApp message that the report card is ready, with a link to the parent portal. This goes to real parents. Parents already told aren't sent it again.`}
                  trigger={<Button className="w-full" disabled={!whatsapp}><Send className="size-4" aria-hidden /> Tell parents</Button>} />
                {!whatsapp && <p className="text-xs text-muted-foreground">WhatsApp isn&apos;t set up yet, so parents can&apos;t be told from here. They can still see the cards in the portal.</p>}
                <ConfirmAction action={unpublishAction} fields={ids} confirmLabel="Unpublish"
                  title="Unpublish these report cards?" description="Parents and students stop seeing them until you publish again. Use this to correct a score or comment."
                  trigger={<Button variant="outline" className="w-full">Unpublish</Button>} />
              </>
            )}
            {!allIn && r.sheets.length > 0 && <p className="text-xs text-muted-foreground">Publishing opens once every subject started is submitted.</p>}
          </section>
          {admin && (
            <section className="surface rounded-xl p-4">
              <h2 className="mb-3 font-heading text-base font-semibold text-ink">On every card</h2>
              <ClassInfoForm ids={ids} headComment={r.rc?.head_comment ?? ""} nextTermOn={r.rc?.next_term_on ?? ""} headTitle={r.settings.headTitle} locked={published} />
            </section>
          )}
          <BrandNote schoolId={user.schoolId} />
        </aside>
      </div>
    </>
  );
}

function Step({ done, text }: { done: boolean; text: string }) {
  return (
    <li className="flex items-center gap-2">
      {done ? <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden /> : <Circle className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      <span className={done ? "text-ink" : "text-muted-foreground"}>{text}</span>
    </li>
  );
}

async function BrandNote({ schoolId }: { schoolId: string }) {
  const brand = await brandById(schoolId);
  if (brand?.logo) return null;
  return <p className="px-1 text-xs text-muted-foreground">Add your school&apos;s logo in Settings and it prints at the top of every card.</p>;
}
