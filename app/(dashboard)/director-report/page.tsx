import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { schoolWeek, type DirectorReport } from "@/lib/director-report";
import { loadDirectorReport } from "@/lib/director-report-server";
import { STATUS_LABEL } from "@/lib/scheme";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PrintButton } from "../reports/print-button";

export const metadata: Metadata = { title: "Director's report" };

const dayShort = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const shift = (iso: string, days: number) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "–");
const SKIP: Record<string, string> = { no_questions: "no approved questions", no_scheme: "no scheme for the week" };

function Stat({ label, value, note, warn }: { label: string; value: string | number; note?: string; warn?: boolean }) {
  return (
    <div className="surface rounded-xl p-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`mt-1 text-2xl font-semibold tabular-nums ${warn ? "text-amber-800" : "text-ink"}`}>{value}</dd>
      {note && <dd className="mt-0.5 text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="surface rounded-xl p-5 break-inside-avoid" aria-labelledby={id}>
      <h2 id={id} className="font-semibold text-ink">{title}</h2>
      {note && <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

const th = "py-2 pr-3 text-left text-xs font-medium text-muted-foreground";
const td = "py-2 pr-3 tabular-nums";

export default async function DirectorReportPage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const user = await requireSchoolArea("director-report");
  await requireFeature(user.schoolId, "briefing");
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).single();
  const tz = (school?.timezone as string | undefined) ?? "Africa/Lagos";
  const today = localDate(new Date(), tz);
  const { week } = await searchParams;
  const { from, to } = schoolWeek(week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : today);
  const thisWeek = schoolWeek(today).from;
  const r: DirectorReport = await loadDirectorReport(db, user.schoolId, from, to, tz);
  const L = r.lessons;
  const nothing = !r.parts.timetable && !r.parts.scheme && !r.parts.quiz;

  return (
    <>
      <PageHeader title="Director's report" description={`Teaching for the week of ${dayShort(from)} to ${dayShort(to)}${from === thisWeek ? " (this week, so far)" : ""}.`}>
        <div className="flex items-center gap-2 print:hidden">
          <Button asChild variant="outline" size="sm"><Link href={`/director-report?week=${shift(from, -7)}`}><ChevronLeft className="size-4" aria-hidden /> Last week</Link></Button>
          {from < thisWeek && <Button asChild variant="outline" size="sm"><Link href={`/director-report?week=${shift(from, 7)}`}>Next week <ChevronRight className="size-4" aria-hidden /></Link></Button>}
          <PrintButton />
        </div>
      </PageHeader>

      {nothing ? (
        <p className="surface rounded-xl p-6 text-sm text-muted-foreground">
          This report covers the timetable, the scheme of work and the daily quiz. Your school doesn&apos;t have those yet; ask TapIn to turn them on.
        </p>
      ) : (
        <div className="space-y-6">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {r.parts.timetable && <Stat label="Lessons taught" value={L.timetabled ? `${L.taught - L.unscheduled} of ${L.timetabled}` : L.taught} note={L.timetabled ? `${pct(L.taught - L.unscheduled, L.timetabled)} of the timetable${L.unscheduled ? `, plus ${L.unscheduled} not on it` : ""}` : undefined} />}
            {r.parts.timetable && <Stat label="Missed" value={L.missed} note={L.late ? `and ${L.late} started late` : "no tap-in 15 minutes in"} warn={L.missed > 0} />}
            {!r.parts.timetable && <Stat label="Lessons taught" value={L.taught} />}
            <Stat label="Short or not tapped out" value={L.short + L.noTapOut} note={`${L.short} under the time, ${L.noTapOut} closed by the system`} warn={L.short + L.noTapOut > 0} />
            {r.parts.quiz ? <Stat label="Quiz average" value={r.quizzes.average == null ? "–" : `${Math.round(r.quizzes.average)}%`} note={`${r.quizzes.sent} quizzes, ${pct(r.quizzes.took, r.quizzes.recipients)} of students took them`} warn={r.quizzes.average != null && r.quizzes.average < 50} />
              : <Stat label="Topic covered fully" value={L.covered.full} note={`${L.covered.partial} partly, ${L.covered.none} not covered`} />}
          </dl>

          <Section id="teachers-h" title="Teachers" note="Most to follow up first.">
            {r.teachers.length === 0 ? <p className="text-sm text-muted-foreground">No lessons this week.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead><tr className="border-b border-border">
                    <th className={th}>Teacher</th>
                    {r.parts.timetable && <th className={th}>Taught</th>}
                    {r.parts.timetable && <th className={th}>Missed</th>}
                    <th className={th}>Short</th><th className={th}>Not tapped out</th>
                    {r.parts.scheme && <th className={th}>No coverage answer</th>}
                    {r.parts.quiz && <th className={th}>Quiz average</th>}
                    {r.parts.quiz && <th className={th}>Questions approved</th>}
                  </tr></thead>
                  <tbody className="divide-y divide-border">
                    {r.teachers.map((t) => (
                      <tr key={t.staffId}>
                        <td className="py-2 pr-3 font-medium text-ink">{t.name}</td>
                        {r.parts.timetable && <td className={td}>{t.timetabled ? `${t.taught - t.unscheduled} of ${t.timetabled}` : t.taught}{t.timetabled && t.unscheduled ? ` (+${t.unscheduled} extra)` : ""}</td>}
                        {r.parts.timetable && <td className={`${td} ${t.missed ? "font-semibold text-amber-800" : ""}`}>{t.missed}{t.late ? ` (+${t.late} late)` : ""}</td>}
                        <td className={`${td} ${t.short ? "text-amber-800" : ""}`}>{t.short}</td>
                        <td className={`${td} ${t.noTapOut ? "text-amber-800" : ""}`}>{t.noTapOut}</td>
                        {r.parts.scheme && <td className={td}>{t.unanswered}</td>}
                        {r.parts.quiz && <td className={td}>{t.quizAverage == null ? "–" : `${Math.round(t.quizAverage)}%`}</td>}
                        {r.parts.quiz && <td className={td}>{t.approved}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          {r.parts.timetable && r.missedList.length > 0 && (
            <Section id="missed-h" title="Missed lessons" note="Nobody tapped in 15 minutes after the period started.">
              <ul className="divide-y divide-border text-sm">
                {r.missedList.map((m, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2 py-2">
                    <span className="text-ink">{dayShort(m.date)} · {m.period_name} · {m.subject_name} · {m.class_name}</span>
                    <span className="text-muted-foreground">{(m.staff_id && r.teachers.find((t) => t.staffId === m.staff_id)?.name) || "No teacher set"}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {r.parts.scheme && (
            <Section id="scheme-h" title="Scheme of work" note="How far each class has got: the last week whose topic was covered fully.">
              {r.schemes.length === 0 ? <p className="text-sm text-muted-foreground">No schemes for this term yet.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[600px] text-sm">
                    <thead><tr className="border-b border-border">
                      <th className={th}>Class and subject</th><th className={th}>Covered up to</th><th className={th}>Pace</th><th className={th}>Scheme</th>
                      {r.parts.quiz && <th className={th}>Next week&apos;s questions</th>}
                    </tr></thead>
                    <tbody className="divide-y divide-border">
                      {r.schemes.map((s) => (
                        <tr key={s.schemeId}>
                          <td className="py-2 pr-3"><Link href={`/scheme/${s.schemeId}`} className="font-medium text-ink hover:underline">{s.className} · {s.subjectName}</Link></td>
                          <td className={td}>{s.reached ? `Week ${s.reached}` : "Not started"}{s.carried ? <span className="ml-1 text-xs text-muted-foreground">(topic carried forward)</span> : null}{r.nextWeek != null && s.nextWeekTopic == null ? <span className="block text-xs text-amber-800">No topic yet for week {r.nextWeek}</span> : null}</td>
                          <td className={`${td} ${s.behind ? "font-semibold text-amber-800" : "text-emerald-800"}`}>{s.behind ? `${s.behind} week${s.behind === 1 ? "" : "s"} behind` : "On track"}</td>
                          <td className="py-2 pr-3"><Badge variant={s.status === "approved" ? "default" : "secondary"}>{STATUS_LABEL[s.status]}</Badge></td>
                          {r.parts.quiz && <td className={td}>{s.nextWeekTopic == null ? <span className="text-muted-foreground">No topic</span> : s.nextWeekQuestions ? s.nextWeekQuestions : <span className="text-amber-800">None approved</span>}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
          )}

          {r.parts.quiz && (
            <div className="grid gap-6 lg:grid-cols-2">
              <Section id="quiz-h" title="Quiz results" note="Lowest average first.">
                {r.quizzes.rows.length === 0 ? <p className="text-sm text-muted-foreground">No quizzes this week.</p> : (
                  <ul className="divide-y divide-border text-sm">
                    {r.quizzes.rows.map((q) => (
                      <li key={q.classSubject} className="py-2">
                        <div className="flex justify-between gap-3">
                          <span className="font-medium text-ink">{q.classSubject}</span>
                          <span className={`font-semibold tabular-nums ${q.average != null && q.average < 50 ? "text-amber-800" : "text-ink"}`}>{q.average == null ? "–" : `${Math.round(q.average)}%`}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">{q.quizzes} quiz{q.quizzes === 1 ? "" : "zes"} · {pct(q.took, q.sent)} took them{q.revise.length ? ` · needs revision: ${q.revise.join(", ")}` : ""}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
              <Section id="gaps-h" title="Gaps to fix" note="Covered lessons that sent no quiz, and next week's topics with no questions.">
                {r.quizzes.skips.length === 0 && r.quizzes.noQuestionsNextWeek.length === 0 ? <p className="text-sm text-muted-foreground">None.</p> : (
                  <ul className="divide-y divide-border text-sm">
                    {r.quizzes.skips.map((s, i) => (
                      <li key={`s${i}`} className="py-2"><span className="text-ink">{dayShort(s.date)} · {s.subject_name} · {s.class_name}</span><span className="block text-xs text-muted-foreground">No quiz: {SKIP[s.reason]}</span></li>
                    ))}
                    {r.quizzes.noQuestionsNextWeek.map((s) => (
                      <li key={s.schemeId} className="py-2"><Link href={`/scheme/${s.schemeId}`} className="text-ink hover:underline">{s.className} · {s.subjectName}</Link><span className="block text-xs text-muted-foreground">Next week, &ldquo;{s.nextWeekTopic}&rdquo;, has no approved questions</span></li>
                    ))}
                  </ul>
                )}
              </Section>
            </div>
          )}
        </div>
      )}
    </>
  );
}
