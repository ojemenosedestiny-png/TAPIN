import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { schoolHas } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { addDays, mondayOf } from "@/lib/lesson-loop";
import { teachRights, weekTimetable } from "@/lib/teach-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { TeachNav } from "@/components/teach/teach-nav";
import { WeekGrid } from "@/components/teach/week-grid";

export const metadata: Metadata = { title: "My timetable" };

const long = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

export default async function TeachTimetablePage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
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
  const today = localDate(new Date(), school?.timezone ?? "Africa/Lagos");
  const asked = sp.week && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) && !Number.isNaN(Date.parse(sp.week)) ? sp.week : today;
  const monday = mondayOf(asked);
  const week = rights.staffId ? await weekTimetable(db, user.schoolId, { staffId: rights.staffId, date: monday }) : null;
  const periods = week?.days.reduce((n, d) => n + d.cells.length, 0) ?? 0;

  return (
    <>
      <PageHeader title="My timetable" description="Your periods for the week, from the school's timetable." />
      <TeachNav current="/teach/timetable" extra={{ scheme, quiz }} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Week of <span className="font-medium text-ink">{long(monday)}</span>{week ? ` · ${periods} ${periods === 1 ? "period" : "periods"}` : ""}</p>
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm"><Link href={`/teach/timetable?week=${addDays(monday, -7)}`}><ChevronLeft className="size-4" aria-hidden /> Last week</Link></Button>
          {monday !== mondayOf(today) && <Button asChild variant="outline" size="sm"><Link href="/teach/timetable">This week</Link></Button>}
          <Button asChild variant="outline" size="sm"><Link href={`/teach/timetable?week=${addDays(monday, 7)}`}>Next week <ChevronRight className="size-4" aria-hidden /></Link></Button>
        </div>
      </div>
      {!rights.staffId ? (
        <p className="surface rounded-xl p-5 text-sm text-muted-foreground">Your login isn&apos;t linked to a staff record yet, so there&apos;s no timetable to show. Ask the school office.</p>
      ) : !week ? (
        <p className="surface rounded-xl p-5 text-sm text-muted-foreground">The school&apos;s timetable isn&apos;t set up in TapIn.</p>
      ) : (
        <WeekGrid week={week} today={today} show="class" />
      )}
    </>
  );
}
