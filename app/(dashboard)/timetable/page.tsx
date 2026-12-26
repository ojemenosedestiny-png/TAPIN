import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Upload } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { DAYS, addDays, isoDay, mondayOf } from "@/lib/lesson-loop";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { cn } from "@/lib/utils";
import { CopyMondayButton, CopyWeekButton, PeriodForm, SlotCell } from "./forms";
import { deletePeriod } from "./actions";
import { SheetImport } from "./sheet-import";

export const metadata: Metadata = { title: "Timetable" };

type Period = { id: string; day: number; name: string; starts_at: string; ends_at: string; kind: string };
const nice = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const hm = (t: string) => t.slice(0, 5);

export default async function TimetablePage({ searchParams }: { searchParams: Promise<{ week?: string; class?: string }> }) {
  const user = await requireSchoolArea("timetable");
  await requireFeature(user.schoolId, "lesson_loop");
  const sp = await searchParams;
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).maybeSingle();
  const today = localDate(new Date(), (school?.timezone as string | undefined) ?? "Africa/Lagos");
  const week = sp.week && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) && !Number.isNaN(Date.parse(sp.week)) ? mondayOf(sp.week) : mondayOf(today);

  const [{ data: periodRows }, { data: classes }, { data: subjects }, { data: staff }, { data: rooms }] = await Promise.all([
    db.from("periods").select("id, day, name, starts_at, ends_at, kind").eq("school_id", user.schoolId).order("day").order("starts_at"),
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name"),
    db.from("subjects").select("id, name").eq("school_id", user.schoolId).order("name"),
    db.from("staff").select("id, name").eq("school_id", user.schoolId).eq("status", "active").order("name").limit(500),
    db.from("classrooms").select("id, name").eq("school_id", user.schoolId).order("name"),
  ]);
  const periods = (periodRows ?? []) as Period[];
  const classId = (classes ?? []).find((c) => c.id === sp.class)?.id ?? classes?.[0]?.id ?? null;
  const className = (classes ?? []).find((c) => c.id === classId)?.name ?? "";

  // The class's timetable in force this week: its own rows, or the latest earlier week's.
  let effWeek: string | null = null;
  let slots: { period_id: string; subject_id: string | null; staff_id: string | null; classroom_id: string | null }[] = [];
  if (classId) {
    const { data: latest } = await db.from("timetable_slots").select("week_start").eq("school_id", user.schoolId).eq("class_id", classId)
      .lte("week_start", week).order("week_start", { ascending: false }).limit(1).maybeSingle();
    effWeek = (latest?.week_start as string | undefined) ?? null;
    if (effWeek) {
      const { data } = await db.from("timetable_slots").select("period_id, subject_id, staff_id, classroom_id").eq("class_id", classId).eq("week_start", effWeek);
      slots = data ?? [];
    }
  }
  const days = DAYS.filter((d) => d.day <= 5 || periods.some((p) => p.day === d.day));

  // Missed and short lessons this week (kept for reports; nobody is alerted).
  const weekEnd = addDays(week, 6);
  const [{ data: missed }, { data: short }] = await Promise.all([
    db.from("missed_lessons").select("id, date, class_name, subject_name, period_name, status").eq("school_id", user.schoolId).gte("date", week).lte("date", weekEnd).order("date").limit(100),
    db.from("lessons").select("id, date, class_name, subject_name, duration_minutes, period_minutes").eq("school_id", user.schoolId).gte("date", week).lte("date", weekEnd).contains("flags", ["short"]).order("date").limit(100),
  ]);

  const link = (w: string, c = classId) => `/timetable?week=${w}${c ? `&class=${c}` : ""}`;

  return (
    <>
      <PageHeader title="Timetable" description="Which class has which subject, teacher and room in each period. A week you don't change keeps the last week's timetable.">
        <Button asChild variant="outline"><Link href="/documents?kind=timetable"><Upload className="size-4" aria-hidden /> Upload as PDF or photo</Link></Button>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm"><Link href={link(addDays(week, -7))} aria-label="Previous week"><ChevronLeft className="size-4" /></Link></Button>
        <p className="min-w-44 text-center font-medium text-ink">Week of {nice(week)}</p>
        <Button asChild variant="outline" size="sm"><Link href={link(addDays(week, 7))} aria-label="Next week"><ChevronRight className="size-4" /></Link></Button>
        {week !== mondayOf(today) && <Button asChild variant="ghost" size="sm"><Link href={link(mondayOf(today))}>This week</Link></Button>}
        <div className="ml-auto"><CopyWeekButton week={week} /></div>
      </div>

      {(classes ?? []).length === 0 ? (
        <p className="surface rounded-xl p-6 text-sm text-muted-foreground">Add your classes first, on the Classes page.</p>
      ) : (
        <>
          <nav aria-label="Classes" className="mb-4 flex flex-wrap gap-2">
            {(classes ?? []).map((c) => (
              <Link key={c.id} href={link(week, c.id)} aria-current={c.id === classId ? "page" : undefined}
                className={cn("rounded-full border px-3 py-1 text-sm", c.id === classId ? "border-brand bg-brand-light font-medium text-brand-dark" : "border-border text-ink hover:bg-muted")}>
                {c.name}
              </Link>
            ))}
          </nav>

          <section className="surface mb-8 rounded-xl p-5" aria-labelledby="grid-title">
            <h2 id="grid-title" className="font-semibold text-ink">{className}</h2>
            <p className="mb-4 text-sm text-muted-foreground">
              {!effWeek ? "No timetable yet. Choose a subject for each period below; the teacher is filled in from who teaches it."
                : effWeek === week ? "This week has its own timetable."
                : `This week follows the week of ${nice(effWeek)}. A change here applies from this week on.`}
            </p>
            {periods.length === 0 ? (
              <p className="text-sm text-muted-foreground">Add the school&apos;s periods first (below).</p>
            ) : (
              <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-5">
                {days.map((d) => {
                  const mine = periods.filter((p) => p.day === d.day);
                  const date = addDays(week, d.day - 1);
                  return (
                    <div key={d.day} className={cn("rounded-lg border border-border p-3", date === today && "border-brand")}>
                      <h3 className="mb-2 text-sm font-semibold text-ink">{d.name} <span className="font-normal text-muted-foreground">{nice(date).replace(/ \d{4}$/, "")}</span></h3>
                      {mine.length === 0 ? <p className="text-sm text-muted-foreground">No periods.</p> : (
                        <ul className="space-y-3">
                          {mine.map((p) => (
                            <li key={p.id}>
                              <p className="mb-1 text-xs font-medium text-muted-foreground">{p.name} · {hm(p.starts_at)}–{hm(p.ends_at)}</p>
                              {p.kind === "break" ? <p className="rounded-md bg-muted px-3 py-1.5 text-sm text-muted-foreground">Break</p> : (
                                <SlotCell key={`${effWeek}-${p.id}`} week={week} classId={classId!} periodId={p.id} label={`${d.name} ${p.name}`}
                                  slot={slots.find((s) => s.period_id === p.id) ?? null} subjects={subjects ?? []} staff={staff ?? []} rooms={rooms ?? []} />
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          {classId && periods.length > 0 && (
            <SheetImport classId={classId} className={className} week={week} weekLabel={nice(week)} subjects={subjects ?? []} />
          )}
        </>
      )}

      <div className="mb-8 grid gap-6 lg:grid-cols-[1fr_360px]">
        <section className="surface rounded-xl" aria-labelledby="periods-title">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
            <h2 id="periods-title" className="font-semibold text-ink">Periods</h2>
            {periods.some((p) => p.day === 1) && <CopyMondayButton />}
          </div>
          {periods.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No periods yet. Add Monday&apos;s, then copy them to the other days.</p> : (
            <ul className="divide-y divide-border">
              {DAYS.filter((d) => periods.some((p) => p.day === d.day)).map((d) => (
                <li key={d.day} className="px-5 py-4">
                  <h3 className="mb-2 text-sm font-semibold text-ink">{d.name}</h3>
                  <ul className="space-y-2">
                    {periods.filter((p) => p.day === d.day).map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
                        <details className="min-w-0 flex-1">
                          <summary className="cursor-pointer text-sm text-ink">
                            {p.name} · {hm(p.starts_at)}–{hm(p.ends_at)}{p.kind === "break" ? <span className="text-muted-foreground"> · break</span> : null}
                          </summary>
                          <div className="mt-3 max-w-sm"><PeriodForm period={p} /></div>
                        </details>
                        <ConfirmDelete action={deletePeriod} id={p.id} label="Delete" title={`Delete ${d.name} ${p.name}?`}
                          body="Its lessons on the timetable go too, in every week." />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside className="surface h-fit rounded-xl p-5">
          <h2 className="mb-4 font-semibold text-ink">Add a period</h2>
          <PeriodForm day={isoDay(today) <= 5 ? isoDay(today) : 1} />
        </aside>
      </div>

      <section className="surface rounded-xl" aria-labelledby="missed-title">
        <div className="border-b border-border px-5 py-4">
          <h2 id="missed-title" className="font-semibold text-ink">Missed and short lessons this week</h2>
          <p className="text-sm text-muted-foreground">Missed: nobody tapped in 15 minutes after the period started. Short: under 60% of the period. Kept for reports; nobody is alerted.</p>
        </div>
        {(missed ?? []).length + (short ?? []).length === 0 ? <p className="p-5 text-sm text-muted-foreground">None this week.</p> : (
          <ul className="divide-y divide-border">
            {(missed ?? []).map((m) => (
              <li key={m.id} className="flex flex-wrap justify-between gap-2 px-5 py-3 text-sm">
                <span className="text-ink">{nice(m.date as string).replace(/ \d{4}$/, "")} · {m.period_name} · {m.class_name} {m.subject_name}</span>
                <span className={m.status === "late" ? "text-amber-800" : "text-red-700"}>{m.status === "late" ? "Started late" : "Missed"}</span>
              </li>
            ))}
            {(short ?? []).map((l) => (
              <li key={l.id} className="flex flex-wrap justify-between gap-2 px-5 py-3 text-sm">
                <span className="text-ink">{nice(l.date as string).replace(/ \d{4}$/, "")} · {l.class_name} {l.subject_name}</span>
                <span className="text-amber-800">Short: {l.duration_minutes ?? "?"} of {l.period_minutes ?? "?"} minutes</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
