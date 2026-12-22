import Link from "next/link";
import { BookOpen, ChevronRight, ClipboardList, ExternalLink, FileText } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyTime, localDate } from "@/lib/time";
import { STATE_LABEL, STATE_TONE, markText, type StudentTab } from "@/lib/assignments";
import { childAssignments } from "@/lib/assignments-server";
import { studentLessons, studentQuizResults, weekTimetable, type PortalStudent } from "@/lib/teach-server";
import { WeekGrid } from "@/components/teach/week-grid";
import { cn } from "@/lib/utils";

const TABS: { key: StudentTab; label: string }[] = [
  { key: "today", label: "Today" }, { key: "timetable", label: "Timetable" }, { key: "lessons", label: "Lessons" },
  { key: "assignments", label: "Assignments" }, { key: "results", label: "Results" },
];

export function StudentTabs({ tab }: { tab: StudentTab }) {
  return (
    <nav aria-label="My pages" className="-mx-1 mb-5 flex gap-1 overflow-x-auto px-1 pb-1">
      {TABS.map((t) => (
        <Link key={t.key} href={t.key === "today" ? "/my-day" : `/my-day?tab=${t.key}`} aria-current={tab === t.key ? "page" : undefined}
          className={cn("flex min-h-11 shrink-0 items-center rounded-full px-4 text-sm font-semibold transition-colors",
            tab === t.key ? "bg-brand text-white" : "bg-card text-muted-foreground ring-1 ring-border hover:text-ink")}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

const dayText = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
const shortDay = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: tz });
const dueText = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });

export async function PortalTab({ tab, student }: { tab: StudentTab; student: PortalStudent }) {
  if (tab === "timetable") return <Timetable s={student} />;
  if (tab === "lessons") return <Lessons s={student} />;
  if (tab === "assignments") return <Assignments s={student} />;
  if (tab === "results") return <Results s={student} />;
  return null;
}

async function Timetable({ s }: { s: PortalStudent }) {
  const today = localDate(new Date(), s.timezone);
  const week = s.classId ? await weekTimetable(createAdminClient(), s.schoolId, { classId: s.classId, date: today }) : null;
  if (!week) return <Empty icon={<BookOpen className="size-5" />} title="No timetable yet" body="Your school hasn't put the timetable in TapIn yet." />;
  return <WeekGrid week={week} today={today} show="teacher" />;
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

async function Results({ s }: { s: PortalStudent }) {
  const db = createAdminClient();
  const [quizzes, work] = await Promise.all([studentQuizResults(db, s, 40), childAssignments(db, s)]);
  const marked = work.filter((a) => a.state === "marked");
  if (!quizzes.length && !marked.length) return <Empty icon={<ClipboardList className="size-5" />} title="No results yet" body="Your quiz scores and marked assignments show here. Exam results come later in the term." />;
  const avg = quizzes.length ? Math.round((quizzes.reduce((t, q) => t + q.score / q.total, 0) / quizzes.length) * 100) : null;
  return (
    <div className="grid gap-4 md:grid-cols-2">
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
