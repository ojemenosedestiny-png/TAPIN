import Link from "next/link";
import { Suspense } from "react";
import { Award, BookOpen, ChevronRight, ClipboardList, ExternalLink, FileText, Timer } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyTime, localDate } from "@/lib/time";
import { STATE_LABEL, STATE_TONE, markText, type StudentTab } from "@/lib/assignments";
import { childAssignments } from "@/lib/assignments-server";
import { studentLessons, studentQuizResults, weekTimetable, type PortalStudent } from "@/lib/teach-server";
import { STUDENT_TEST_LABEL, type StudentTestState } from "@/lib/cbt";
import { studentTests, type CbtStudent, type StudentTest } from "@/lib/cbt-server";
import { childCards } from "@/lib/results-server";
import { brandById } from "@/lib/brand-server";
import { WeekGrid } from "@/components/teach/week-grid";
import { DocumentList } from "@/components/documents/document-list";
import { documentsForClass } from "@/lib/class-documents-server";
import { schoolHas } from "@/lib/plans";
import { ReportCard } from "@/components/results/report-card";
import { TermPicker } from "@/components/results/term-picker";
import { PrintButton } from "@/app/(dashboard)/reports/print-button";
import { cn } from "@/lib/utils";

const TABS: { key: StudentTab; label: string }[] = [
  { key: "today", label: "Today" }, { key: "timetable", label: "Timetable" }, { key: "lessons", label: "Lessons" },
  { key: "assignments", label: "Assignments" }, { key: "tests", label: "Tests" }, { key: "results", label: "Results" },
];

export function StudentTabs({ tab, tests }: { tab: StudentTab; tests: boolean }) {
  return (
    <nav aria-label="My pages" className="-mx-1 mb-5 hidden gap-1 overflow-x-auto px-1 pb-1 sm:flex print:hidden">
      {TABS.filter((t) => tests || t.key !== "tests").map((t) => (
        <Link key={t.key} href={t.key === "today" ? "/my-day" : `/my-day?tab=${t.key}`} aria-current={tab === t.key ? "page" : undefined}
          className={cn("flex min-h-11 shrink-0 items-center rounded-full px-4 text-sm font-semibold transition-colors",
            tab === t.key ? "btn-duo" : "bg-card text-muted-foreground ring-1 ring-border hover:text-ink")}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

const dayText = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
const shortDay = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: tz });
const dueText = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });

export async function PortalTab({ tab, student, cbt, term }: { tab: StudentTab; student: PortalStudent; cbt: CbtStudent | null; term?: string }) {
  if (tab === "timetable") return <Timetable s={student} />;
  if (tab === "lessons") return <Lessons s={student} />;
  if (tab === "assignments") return <Assignments s={student} />;
  if (tab === "tests" && cbt) return <Tests s={cbt} />;
  if (tab === "results") return <Results s={student} term={term} />;
  return null;
}

const TEST_TONE: Record<StudentTestState, string> = {
  in_progress: "bg-amber-100 text-amber-900", open: "bg-emerald-100 text-emerald-900", upcoming: "bg-sky-100 text-sky-900", done: "bg-muted text-ink", missed: "bg-muted text-muted-foreground",
};

/** A list of the class's tests: open and in-progress ones stand out. */
export function TestList({ tests, tz }: { tests: StudentTest[]; tz: string }) {
  return (
    <ul className="space-y-2">
      {tests.map((t) => {
        const live = t.state === "open" || t.state === "in_progress";
        return (
          <li key={t.id}>
            <Link href={`/my-day/test/${t.id}`} className={cn("flex min-h-16 items-center gap-3 rounded-2xl border-2 bg-card px-4 py-3 hover:bg-muted/40", live ? "border-brand" : "border-border")}>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 block font-semibold text-ink">{t.title}</span>
                <span className="line-clamp-2 block text-sm text-muted-foreground">{t.subject} · {t.minutes} min · {t.state === "upcoming" ? `opens ${dueText(t.opens_at, tz)}` : `closes ${dueText(t.closes_at, tz)}`}</span>
              </span>
              {t.state === "done" && t.total ? <span className="text-base font-semibold tabular-nums text-ink">{t.score}/{t.total}</span>
                : <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", TEST_TONE[t.state])}>{t.state === "open" ? "Start" : STUDENT_TEST_LABEL[t.state]}</span>}
              <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

async function Tests({ s }: { s: CbtStudent }) {
  const list = await studentTests(createAdminClient(), s);
  if (!list.length) return <Empty icon={<Timer className="size-5" />} title="No tests" body="When a teacher sets a test for your class, it shows here with the time it opens." />;
  const now = list.filter((t) => t.state !== "done" && t.state !== "missed");
  const past = list.filter((t) => !now.includes(t));
  return (
    <div className="space-y-6">
      {now.length > 0 && <section aria-label="Coming up"><h2 className="mb-2 text-sm font-semibold text-muted-foreground">Now and coming up</h2><TestList tests={now} tz={s.timezone} /></section>}
      {past.length > 0 && <section aria-label="Finished"><h2 className="mb-2 text-sm font-semibold text-muted-foreground">Finished</h2><TestList tests={past} tz={s.timezone} /></section>}
    </div>
  );
}

async function TermCard({ s, term }: { s: PortalStudent; term?: string }) {
  const db = createAdminClient();
  const r = await childCards(db, { id: s.id, schoolId: s.schoolId }, { termId: term, today: localDate(new Date(), s.timezone) });
  if (!r) return null;
  if (r.held) return <p className="surface rounded-2xl p-5 text-base text-ink">Your report card is ready. Please see the school office.</p>;
  if (!r.view) return null;
  const [brand, { data: school }] = await Promise.all([brandById(s.schoolId), db.from("schools").select("address").eq("id", s.schoolId).single()]);
  return (
    <section aria-labelledby="card-h" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <h2 id="card-h" className="flex items-center gap-2 font-semibold text-ink"><Award className="size-5 text-brand" aria-hidden /> Report card</h2>
        <div className="flex items-center gap-3">
          <Suspense><TermPicker terms={r.terms} value={r.terms.some((t) => t.id === term) ? term! : r.terms[0]?.id ?? ""} /></Suspense>
          <PrintButton />
        </div>
      </div>
      <ReportCard v={r.view} brand={brand} address={(school?.address as string) ?? null} />
    </section>
  );
}

async function Timetable({ s }: { s: PortalStudent }) {
  const today = localDate(new Date(), s.timezone);
  const db = createAdminClient();
  const [week, docs] = await Promise.all([
    s.classId ? weekTimetable(db, s.schoolId, { classId: s.classId, date: today }) : Promise.resolve(null),
    schoolHas(db, s.schoolId, "teacher_portal").then((on) => (on ? documentsForClass(db, s.schoolId, s.classId) : [])),
  ]);
  if (!week && !docs.length) return <Empty icon={<BookOpen className="size-5" />} title="No timetable yet" body="Your school hasn't put the timetable in TapIn yet." />;
  return (
    <div className="space-y-6">
      {week && <WeekGrid week={week} today={today} show="teacher" />}
      {docs.length > 0 && (
        <section aria-labelledby="class-docs-h" className="space-y-3">
          <h2 id="class-docs-h" className="text-sm font-semibold text-muted-foreground">Timetables and documents from your school</h2>
          <DocumentList docs={docs} tz={s.timezone} />
        </section>
      )}
    </div>
  );
}

async function Lessons({ s }: { s: PortalStudent }) {
  const list = await studentLessons(createAdminClient(), s);
  if (!list.length) return <Empty icon={<BookOpen className="size-5" />} title="No lessons yet this week" body="When your teacher starts a lesson, its topic and notes show here." />;
  const byDay = new Map<string, typeof list>();
  for (const l of list) byDay.set(l.date, [...(byDay.get(l.date) ?? []), l]);
  const today = localDate(new Date(), s.timezone);
  return (
    <div className="space-y-6">
      {[...byDay.entries()].map(([day, lessons]) => (
        <section key={day} aria-label={dayText(day)}>
          <h2 className="mb-2 text-sm font-semibold text-muted-foreground">{day === today ? "Today" : dayText(day)}</h2>
          <ul className="space-y-3">
            {lessons.map((l) => (
              <li key={l.id} className="surface rounded-2xl p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-lg font-semibold text-ink">{l.subject_name}</h3>
                  <span className="text-xs tabular-nums text-muted-foreground">{friendlyTime(l.started_at, s.timezone)}</span>
                </div>
                {l.topic ? (
                  <>
                    <p className="mt-1 font-medium text-ink">{l.topic}</p>
                    {l.objectives.length > 0 && (
                      <div className="mt-3">
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">By the end you should be able to</p>
                        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-ink">{l.objectives.map((o, i) => <li key={i}>{o}</li>)}</ul>
                      </div>
                    )}
                    {l.notes && <div className="mt-3 whitespace-pre-line rounded-xl bg-muted/50 p-4 text-sm leading-6 text-ink">{l.notes}</div>}
                    {l.resources.length > 0 && (
                      <ul className="mt-3 flex flex-wrap gap-2">
                        {l.resources.map((r) => (
                          <li key={r.id}>
                            {r.href ? (
                              <a href={r.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm text-ink hover:bg-muted">
                                {r.kind === "link" ? <ExternalLink className="size-4 text-muted-foreground" aria-hidden /> : <FileText className="size-4 text-muted-foreground" aria-hidden />} {r.title}
                              </a>
                            ) : <span className="text-sm text-muted-foreground">{r.title}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : <p className="mt-1 text-sm text-muted-foreground">No notes for this lesson.</p>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

async function Assignments({ s }: { s: PortalStudent }) {
  const list = await childAssignments(createAdminClient(), s);
  if (!list.length) return <Empty icon={<ClipboardList className="size-5" />} title="No assignments" body="When a teacher sets work for your class, it shows here." />;
  const todo = list.filter((a) => a.state === "open" || a.state === "overdue").sort((a, b) => a.due_at.localeCompare(b.due_at));
  const rest = list.filter((a) => !todo.includes(a));
  return (
    <div className="space-y-6">
      {todo.length > 0 && <AssignmentList title="To do" list={todo} tz={s.timezone} />}
      {rest.length > 0 && <AssignmentList title="Handed in" list={rest} tz={s.timezone} />}
    </div>
  );
}

function AssignmentList({ title, list, tz }: { title: string; list: Awaited<ReturnType<typeof childAssignments>>; tz: string }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-semibold text-muted-foreground">{title}</h2>
      <ul className="space-y-2">
        {list.map((a) => (
          <li key={a.id}>
            <Link href={`/my-day/assignment/${a.id}`} className={cn("surface flex min-h-16 items-center gap-3 rounded-2xl px-4 py-3 hover:bg-muted/40", a.state === "overdue" && "ring-1 ring-red-200")}>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 block font-semibold text-ink">{a.title}</span>
                <span className="block truncate text-sm text-muted-foreground">{a.subject} · due {dueText(a.due_at, tz)}</span>
              </span>
              {a.submission?.mark != null && <span className="text-base font-semibold tabular-nums text-ink">{markText(a.submission.mark, a.max_mark)}</span>}
              <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", STATE_TONE[a.state])}>{STATE_LABEL[a.state]}</span>
              <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

async function Results({ s, term }: { s: PortalStudent; term?: string }) {
  const db = createAdminClient();
  const [quizzes, work] = await Promise.all([studentQuizResults(db, s, 40), childAssignments(db, s)]);
  const marked = work.filter((a) => a.state === "marked");
  const card = <TermCard s={s} term={term} />;
  if (!quizzes.length && !marked.length) return <div className="space-y-6">{card}<Empty icon={<ClipboardList className="size-5" />} title="No quiz or assignment results yet" body="Your quiz scores and marked assignments show here. Your report card shows here once the school publishes it." /></div>;
  const avg = quizzes.length ? Math.round((quizzes.reduce((t, q) => t + q.score / q.total, 0) / quizzes.length) * 100) : null;
  return (
    <div className="space-y-6">
    {card}
    <div className="grid gap-4 print:hidden md:grid-cols-2">
      <section className="surface rounded-2xl p-5" aria-labelledby="q-h">
        <div className="flex items-baseline justify-between">
          <h2 id="q-h" className="font-semibold text-ink">Quizzes</h2>
          {avg != null && <span className="text-sm text-muted-foreground">Average <span className="font-semibold tabular-nums text-ink">{avg}%</span></span>}
        </div>
        {quizzes.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No quizzes yet.</p> : (
          <ul className="mt-2 divide-y divide-border">
            {quizzes.map((q) => (
              <li key={q.id} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0"><span className="block truncate text-sm font-medium text-ink">{q.subject}</span><span className="block truncate text-xs text-muted-foreground">{shortDay(q.date, s.timezone)}{q.topic ? ` · ${q.topic}` : ""}</span></span>
                <span className={cn("shrink-0 text-sm font-semibold tabular-nums", q.score / q.total < 0.5 ? "text-red-700" : "text-ink")}>{q.score}/{q.total}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="surface rounded-2xl p-5" aria-labelledby="a-h">
        <h2 id="a-h" className="font-semibold text-ink">Marked assignments</h2>
        {marked.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">Nothing marked yet.</p> : (
          <ul className="mt-2 divide-y divide-border">
            {marked.map((a) => (
              <li key={a.id}>
                <Link href={`/my-day/assignment/${a.id}`} className="flex items-center justify-between gap-3 py-2.5 hover:bg-muted/40">
                  <span className="min-w-0"><span className="block truncate text-sm font-medium text-ink">{a.title}</span><span className="block truncate text-xs text-muted-foreground">{a.subject}</span></span>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">{markText(a.submission?.mark ?? null, a.max_mark) ?? "Comment"}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
    </div>
  );
}

function Empty({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className="surface flex flex-col items-center gap-2 rounded-2xl px-6 py-10 text-center">
      <span className="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">{icon}</span>
      <p className="font-medium text-ink">{title}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{body}</p>
    </div>
  );
}
