import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, Trash2 } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { localDate } from "@/lib/time";
import { canTeach } from "@/lib/assignments";
import { teachRights } from "@/lib/teach-server";
import { LETTERS, testWhen } from "@/lib/cbt";
import { hasSittings, testById, testQuestions, testResults } from "@/lib/cbt-server";
import { resultSettings } from "@/lib/results-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { cn } from "@/lib/utils";
import { copyToScoresAction, deleteQuestionAction, publishTestAction, removeTestAction, resitAction } from "../actions";
import { TestForm } from "../test-form";
import { AddQuestion, EditQuestion, QuestionImports } from "./question-forms";

export const metadata: Metadata = { title: "Test" };

const TABS = [{ key: "questions", label: "Questions" }, { key: "results", label: "Results" }, { key: "details", label: "Details" }] as const;
type Tab = (typeof TABS)[number]["key"];
const at = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });
const parts = (iso: string, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};

export default async function TestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const user = await requireSchoolArea("tests");
  await requireFeature(user.schoolId, "cbt");
  const db = createAdminClient();
  const [rights, t, { data: school }] = await Promise.all([teachRights(db, user), testById(db, user.schoolId, id), db.from("schools").select("timezone").eq("id", user.schoolId).single()]);
  if (!t || !canTeach(rights, t.class_id, t.subject_id)) notFound();
  const tz = school?.timezone ?? "Africa/Lagos";
  const now = new Date();
  const [qs, started, results, quizOn] = await Promise.all([testQuestions(db, t), hasSittings(db, t.id), schoolHas(db, user.schoolId, "results"), schoolHas(db, user.schoolId, "daily_quiz")]);
  const tab: Tab = TABS.some((x) => x.key === sp.tab) ? (sp.tab as Tab) : started ? "results" : "questions";
  const w = testWhen(t, now);
  const settings = results ? await resultSettings(db, user.schoolId) : null;
  const part = settings?.parts.find((p) => p.key === t.counts_toward) ?? null;
  const admin = isAdminRole(user.role);
  const status = t.status === "draft" ? "Draft: students can't see it" : w === "upcoming" ? `Scheduled: opens ${at(t.opens_at, tz)}` : w === "open" ? `Open now: closes ${at(t.closes_at, tz)}` : `Closed ${at(t.closes_at, tz)}`;
  const idField = { test_id: t.id };

  return (
    <>
      <Link href="/tests" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Tests</Link>
      <PageHeader title={t.title} description={`${t.class_name} · ${t.subject} · ${t.minutes} minutes · ${qs.length} question${qs.length === 1 ? "" : "s"}${t.question_count ? ` (${t.question_count} each)` : ""}${part ? ` · counts as ${part.name}` : ""}`}>
        {t.status === "draft" ? (
          <ConfirmAction action={publishTestAction} fields={{ ...idField, intent: "publish" }} destructive={false} confirmLabel="Publish"
            title="Publish this test?" description={`Students in ${t.class_name} will see it in My Day and can start it from ${at(t.opens_at, tz)} until ${at(t.closes_at, tz)}.`}
            trigger={<Button>Publish</Button>} />
        ) : !started ? (
          <ConfirmAction action={publishTestAction} fields={{ ...idField, intent: "unpublish" }} destructive={false} confirmLabel="Back to draft"
            title="Take it back to draft?" description="Students stop seeing it until you publish again." trigger={<Button variant="outline">Back to draft</Button>} />
        ) : null}
      </PageHeader>
      <p className={cn("-mt-5 mb-5 text-sm font-medium", t.status === "draft" ? "text-muted-foreground" : w === "open" ? "text-emerald-700" : "text-ink")}>{status}</p>

      <nav aria-label="Test" className="-mx-1 mb-5 flex gap-1 overflow-x-auto border-b border-border px-1">
        {TABS.map((x) => (
          <Link key={x.key} href={`/tests/${t.id}?tab=${x.key}`} aria-current={tab === x.key ? "page" : undefined}
            className={cn("-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium", tab === x.key ? "border-primary text-ink" : "border-transparent text-muted-foreground hover:text-ink")}>
            {x.label}
          </Link>
        ))}
      </nav>

      {tab === "questions" && (
        <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
          <div className="space-y-4">
            {started && <p className="surface rounded-xl p-4 text-sm text-muted-foreground">Students have started this test, so its questions are locked.</p>}
            {qs.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No questions yet. Add them one by one, or many at once from Excel.</p> : (
              <ol className="surface divide-y divide-border rounded-xl">
                {qs.map((q, i) => (
                  <li key={q.id} className="p-4">
                    <EditQuestion testId={t.id} q={{ id: q.id, kind: q.kind, body: q.body, options: q.options, answer: q.answer, image: q.image ?? null }} n={i + 1} locked={started}>
                      <p className="whitespace-pre-line text-ink">{q.body}</p>
                      {q.image && /* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link */ <img src={q.image} alt="" className="mt-2 max-h-48 rounded-lg border border-border" />}
                      <ul className="mt-2 grid gap-1 sm:grid-cols-2">
                        {q.options.map((o, j) => (
                          <li key={j} className={cn("flex items-center gap-2 rounded-md px-2 py-1 text-sm", j === q.answer ? "bg-emerald-50 font-medium text-emerald-900" : "text-muted-foreground")}>
                            <span className="w-4">{q.kind === "tf" ? "" : LETTERS[j]}</span>{o}{j === q.answer && <Check className="size-4" aria-label="Right answer" />}
                          </li>
                        ))}
                      </ul>
                      {!started && (
                        <ConfirmAction action={deleteQuestionAction} fields={{ ...idField, question_id: q.id }} confirmLabel="Remove" title="Remove this question?" description="It's taken out of the test."
                          trigger={<button type="button" className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-red-700"><Trash2 className="size-3.5" aria-hidden /> Remove</button>} />
                      )}
                    </EditQuestion>
                  </li>
                ))}
              </ol>
            )}
            {!started && <AddQuestion testId={t.id} />}
          </div>
          {!started && <aside><QuestionImports testId={t.id} quiz={quizOn} /></aside>}
        </div>
      )}

      {tab === "results" && <Results t={t} admin={admin} partName={part?.name ?? null} tz={tz} now={now} />}

      {tab === "details" && (
        <div className="max-w-3xl space-y-6">
          <section className="surface rounded-xl p-5">
            <TestForm testId={t.id} fixedLabel={`${t.class_name} · ${t.subject}`} classes={[]} parts={settings?.parts ?? null} today={localDate(now, tz)}
              initial={{
                title: t.title, instructions: t.instructions ?? "", minutes: t.minutes, open_date: parts(t.opens_at, tz).date, open_time: parts(t.opens_at, tz).time,
                close_date: parts(t.closes_at, tz).date, close_time: parts(t.closes_at, tz).time, question_count: t.question_count ? String(t.question_count) : "",
                show_answers: t.show_answers, counts_toward: t.counts_toward ?? "",
              }} />
          </section>
          <ConfirmAction action={removeTestAction} fields={idField} confirmLabel="Remove test" title="Remove this test?"
            description={started ? "Students stop seeing it. Their sittings and scores are kept for the record." : "It's removed with its questions."}
            trigger={<Button variant="outline" className="text-red-700"><Trash2 className="size-4" aria-hidden /> Remove test</Button>} />
        </div>
      )}
    </>
  );
}

async function Results({ t, admin, partName, tz, now }: { t: NonNullable<Awaited<ReturnType<typeof testById>>>; admin: boolean; partName: string | null; tz: string; now: Date }) {
  const r = await testResults(createAdminClient(), t, now);
  const done = r.roster.filter((x) => x.sitting?.submitted_at).length;
  const going = r.roster.filter((x) => x.sitting && !x.sitting.submitted_at).length;
  const hard = r.questions.filter((q) => q.asked > 0).map((q) => ({ ...q, pct: Math.round((q.right / q.asked) * 100) })).sort((a, b) => a.pct - b.pct).slice(0, 5);
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className="space-y-4">
        <dl className="grid grid-cols-3 gap-3">
          <Stat label="Finished" value={`${done}/${r.roster.length}`} />
          <Stat label="In progress" value={String(going)} />
          <Stat label="Average" value={r.average == null ? "—" : `${r.average}%`} />
        </dl>
        <div className="surface overflow-x-auto rounded-xl">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="border-b border-border">
              <tr className="text-left text-xs text-muted-foreground"><th className="px-4 py-2 font-medium">Student</th><th className="px-2 py-2 font-medium">Score</th><th className="px-2 py-2 font-medium">Finished</th><th className="px-2 py-2 font-medium">Left the page</th><th className="px-4 py-2" /></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {r.roster.map((x) => {
                const s = x.sitting;
                return (
                  <tr key={x.id}>
                    <td className="px-4 py-2 font-medium text-ink">{x.name}{x.voided ? <span className="ml-1 text-xs font-normal text-muted-foreground">(re-sit)</span> : null}</td>
                    <td className="px-2 py-2 tabular-nums">{s?.submitted_at ? <span className={cn((s.score! / s.total!) < 0.5 && "text-red-700")}>{s.score}/{s.total} <span className="text-muted-foreground">({Math.round((s.score! / s.total!) * 100)}%)</span></span> : s ? <span className="text-amber-700">In progress</span> : <span className="text-muted-foreground">Not started</span>}</td>
                    <td className="px-2 py-2 text-muted-foreground">{s?.submitted_at ? at(s.submitted_at, tz) : "—"}</td>
                    <td className={cn("px-2 py-2 tabular-nums", (s?.left_count ?? 0) > 2 ? "text-amber-700" : "text-muted-foreground")}>{s ? `${s.left_count} time${s.left_count === 1 ? "" : "s"}` : "—"}</td>
                    <td className="px-4 py-2 text-right">
                      {admin && s?.submitted_at && (
                        <ConfirmAction action={resitAction} fields={{ test_id: t.id, sitting_id: s.id }} destructive={false} confirmLabel="Allow re-sit"
                          title={`Let ${x.name} sit again?`} description="Their first sitting is kept for the record. They can start again while the test is open, with fresh questions in a new order."
                          trigger={<Button variant="ghost" size="sm">Re-sit</Button>} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">“Left the page” counts how often a student switched away from the test while sitting it. It is shown for your information; nothing was blocked.</p>
      </div>
      <aside className="space-y-4">
        {partName && t.term_id && (
          <section className="surface space-y-2 rounded-xl p-4">
            <h2 className="font-heading text-base font-semibold text-ink">Into results</h2>
            <p className="text-sm text-muted-foreground">Put each finished student&apos;s score into {partName} on the {t.subject} score sheet, scaled to its marks. You can still change them there before submitting.</p>
            <ConfirmAction action={copyToScoresAction} fields={{ test_id: t.id }} destructive={false} confirmLabel={`Put into ${partName}`}
              title={`Put these scores into ${partName}?`} description={`Scores already in ${partName} for these students are replaced. Students who haven't finished are left as they are.`}
              trigger={<Button className="w-full" disabled={!done}>Put into {partName}</Button>} />
          </section>
        )}
        {hard.length > 0 && (
          <section className="surface rounded-xl p-4">
            <h2 className="mb-2 font-heading text-base font-semibold text-ink">Hardest questions</h2>
            <ul className="space-y-2">
              {hard.map((q) => (
                <li key={q.id} className="text-sm">
                  <p className="line-clamp-2 text-ink">{q.body}</p>
                  <p className={cn("text-xs tabular-nums", q.pct < 50 ? "text-red-700" : "text-muted-foreground")}>{q.pct}% right ({q.right} of {q.asked})</p>
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="surface rounded-xl p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums text-ink">{value}</dd>
    </div>
  );
}
