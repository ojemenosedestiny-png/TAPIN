import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen, ChevronRight, ClipboardList, Users } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { schoolHas } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate, localTime } from "@/lib/time";
import { isoDay } from "@/lib/lesson-loop";
import { lessonHistory, myClasses, teachRights, weekTimetable } from "@/lib/teach-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { COVERAGE_TEXT, COVERAGE_TONE, TeachNav } from "@/components/teach/teach-nav";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "My teaching" };

const dayText = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

export default async function TeachPage() {
  const user = await requireSchoolArea("teach");
  await requireFeature(user.schoolId, "teacher_portal");
  const db = createAdminClient();
  const [{ data: school }, rights, scheme, quiz] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    teachRights(db, user),
    schoolHas(db, user.schoolId, "scheme_of_work"),
    schoolHas(db, user.schoolId, "daily_quiz"),
  ]);
  const tz = school?.timezone ?? "Africa/Lagos";
  const now = new Date();
  const today = localDate(now, tz);
  const nowTime = localTime(now, tz);
  const [classes, week, lessons, { data: due }] = await Promise.all([
    myClasses(db, user.schoolId, rights),
    rights.staffId ? weekTimetable(db, user.schoolId, { staffId: rights.staffId, date: today }) : Promise.resolve(null),
    lessonHistory(db, user.schoolId, { staffId: rights.staffId, limit: 5 }),
    rights.staffId
      ? db.from("assignments").select("id, title, due_at, class_id, classes(name), subjects(name)").eq("school_id", user.schoolId).eq("staff_id", rights.staffId)
          .is("removed_at", null).gte("due_at", new Date(now.getTime() - 14 * 86_400_000).toISOString()).order("due_at").limit(8)
      : Promise.resolve({ data: [] }),
  ]);
  const todayCells = week?.days.find((d) => d.day === isoDay(today))?.cells ?? [];
  const dueIds = (due ?? []).map((a) => a.id as string);
  const { data: subs } = dueIds.length ? await db.from("assignment_submissions").select("assignment_id, marked_at").in("assignment_id", dueIds) : { data: [] };

  return (
    <>
      <PageHeader title="My teaching" description="Your timetable, classes, lessons and assignments in one place." />
      <TeachNav current="/teach" extra={{ scheme, quiz }} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="order-2 space-y-6 lg:order-1">
          <section className="surface rounded-xl p-5" aria-labelledby="classes-h">
            <div className="flex items-center justify-between gap-3">
              <h2 id="classes-h" className="font-semibold text-ink">My classes</h2>
              <span className="text-sm text-muted-foreground">{classes.length} {classes.length === 1 ? "class" : "classes"}</span>
            </div>
            {classes.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No classes yet. Ask the school office to make you a class teacher or to give you a class and subject in Staff.</p>
            ) : (
              <ul className="mt-3 grid gap-3 sm:grid-cols-2">
                {classes.map((c) => (
                  <li key={c.id}>
                    <Link href={`/teach/class/${c.id}`} className="group flex h-full items-start gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/40 hover:bg-muted/40">
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Users className="size-5" aria-hidden /></span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-medium text-ink">{c.name}</span>
                          {c.classTeacher && <Badge variant="outline">Class teacher</Badge>}
                        </span>
                        <span className="mt-0.5 block text-sm text-muted-foreground">{c.students} {c.students === 1 ? "student" : "students"}</span>
                        <span className="mt-1 block truncate text-xs text-muted-foreground">{c.subjects === "all" ? "All subjects" : c.subjects.map((s) => s.name).join(", ")}</span>
                      </span>
                      <ChevronRight className="mt-2 size-4 shrink-0 text-muted-foreground group-hover:text-ink" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="surface rounded-xl p-5" aria-labelledby="due-h">
            <h2 id="due-h" className="font-semibold text-ink">Assignments due</h2>
            {(due ?? []).length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">Nothing due in the last two weeks or coming up. Set one from a class page.</p>
            ) : (
              <ul className="mt-2 divide-y divide-border">
                {(due ?? []).map((a) => {
                  const mine = (subs ?? []).filter((s) => s.assignment_id === a.id);
                  const toMark = mine.filter((s) => !s.marked_at).length;
                  const past = new Date(a.due_at as string) < now;
                  return (
                    <li key={a.id as string}>
                      <Link href={`/teach/assignment/${a.id}`} className="flex items-center gap-3 py-3 hover:bg-muted/40">
                        <ClipboardList className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-ink">{a.title as string}</span>
                          <span className="block text-xs text-muted-foreground">
                            {(a.classes as unknown as { name: string } | null)?.name} · {(a.subjects as unknown as { name: string } | null)?.name} · {past ? "was due" : "due"} {dayText(localDate(a.due_at as string, tz))}
                          </span>
                        </span>
                        <span className="shrink-0 text-right text-xs">
                          <span className="block font-medium tabular-nums text-ink">{mine.length} handed in</span>
                          {toMark > 0 && <span className="block text-amber-800">{toMark} to mark</span>}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <aside className="order-1 space-y-6 lg:order-2">
          <section className="surface rounded-xl p-5" aria-labelledby="today-h">
            <div className="flex items-center justify-between">
              <h2 id="today-h" className="font-semibold text-ink">Today</h2>
              <Link href="/teach/timetable" className="text-sm font-medium text-primary hover:underline">Full week</Link>
            </div>
            {!week ? (
              <p className="mt-3 text-sm text-muted-foreground">{rights.staffId ? "The school's timetable isn't set up in TapIn." : "Your login isn't linked to a staff record yet. Ask the school office."}</p>
            ) : todayCells.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No periods for you today.</p>
            ) : (
              <ol className="mt-3 space-y-2">
                {todayCells.map((c) => {
                  const live = nowTime >= c.startsAt && nowTime < c.endsAt;
                  const done = nowTime >= c.endsAt;
                  return (
                    <li key={`${c.period}-${c.startsAt}`} className={cn("flex items-center gap-3 rounded-lg border px-3 py-2.5", live ? "border-primary bg-primary/5" : "border-border", done && "opacity-60")}>
                      <span className="w-12 shrink-0 text-xs tabular-nums text-muted-foreground">{c.startsAt}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink">{c.subject}</span>
                        <span className="block truncate text-xs text-muted-foreground">{c.className}{c.room ? ` · ${c.room}` : ""}</span>
                      </span>
                      {live && <Badge>Now</Badge>}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          <section className="surface rounded-xl p-5" aria-labelledby="recent-h">
            <div className="flex items-center justify-between">
              <h2 id="recent-h" className="font-semibold text-ink">Recent lessons</h2>
              <Link href="/teach/lessons" className="text-sm font-medium text-primary hover:underline">All</Link>
            </div>
            {lessons.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">Lessons you tap in for show here.</p>
            ) : (
              <ul className="mt-2 divide-y divide-border">
                {lessons.map((l) => (
                  <li key={l.id} className="py-2.5">
                    <p className="text-sm font-medium text-ink">{l.subject_name} · {l.class_name}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {dayText(l.date)}{l.topic ? ` · ${l.topic}` : ""}
                      {l.coverage && <span className={cn("rounded-full px-2 py-0.5", COVERAGE_TONE[l.coverage])}>{COVERAGE_TEXT[l.coverage]}</span>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
      {classes.length === 0 && !week && lessons.length === 0 && (
        <div className="mt-6">
          <EmptyState icon={<BookOpen className="size-5" />} title="Nothing here yet" body="Once the school links you to your classes and the timetable, your teaching day shows here." />
        </div>
      )}
    </>
  );
}
