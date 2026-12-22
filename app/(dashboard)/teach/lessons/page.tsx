import type { Metadata } from "next";
import { Presentation } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { schoolHas } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyTime } from "@/lib/time";
import { lessonHistory, myClasses, teachRights } from "@/lib/teach-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { selectClass } from "@/components/forms/field";
import { COVERAGE_TEXT, COVERAGE_TONE, TeachNav } from "@/components/teach/teach-nav";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Lesson history" };

const dayText = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

export default async function LessonHistoryPage({ searchParams }: { searchParams: Promise<{ class?: string }> }) {
  const sp = await searchParams;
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
  const classes = await myClasses(db, user.schoolId, rights);
  const classId = classes.some((c) => c.id === sp.class) ? sp.class : undefined;
  const lessons = await lessonHistory(db, user.schoolId, { staffId: rights.staffId, classId, limit: 100 });
  const byDay = new Map<string, typeof lessons>();
  for (const l of lessons) byDay.set(l.date, [...(byDay.get(l.date) ?? []), l]);

  return (
    <>
      <PageHeader title="Lesson history" description="Every lesson you've tapped in for: the topic taught and how much was covered." />
      <TeachNav current="/teach/lessons" extra={{ scheme, quiz }} />
      {classes.length > 1 && (
        <form className="mb-4 flex items-end gap-2" action="/teach/lessons">
          <label className="sr-only" htmlFor="class">Class</label>
          <select id="class" name="class" defaultValue={classId ?? ""} className={cn(selectClass, "w-56")}>
            <option value="">All my classes</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <Button type="submit" variant="outline" size="sm">Show</Button>
        </form>
      )}
      {lessons.length === 0 ? (
        <EmptyState icon={<Presentation className="size-5" />} title="No lessons yet" body={rights.staffId ? "When you tap in to start a lesson, it's recorded here with the week's topic." : "Your login isn't linked to a staff record yet. Ask the school office."} />
      ) : (
        <div className="space-y-4">
          {[...byDay.entries()].map(([day, list]) => (
            <section key={day} className="surface rounded-xl p-5" aria-label={dayText(day)}>
              <h2 className="text-sm font-semibold text-ink">{dayText(day)}</h2>
              <ul className="mt-2 divide-y divide-border">
                {list.map((l) => (
                  <li key={l.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:gap-4">
                    <span className="w-28 shrink-0 text-xs tabular-nums text-muted-foreground">{friendlyTime(l.started_at, tz)}{l.minutes != null ? ` · ${l.minutes} min` : ""}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-ink">{l.subject_name} · {l.class_name}</span>
                      <span className="block text-sm text-muted-foreground">{l.topic ? `Week ${l.week_no}: ${l.topic}` : "No scheme topic recorded"}{l.coverage_note ? ` · ${l.coverage_note}` : ""}</span>
                    </span>
                    {l.coverage ? <span className={cn("w-fit shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", COVERAGE_TONE[l.coverage])}>{COVERAGE_TEXT[l.coverage]}</span>
                      : l.ended_at ? null : <span className="w-fit shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">In progress</span>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
