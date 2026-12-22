import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ChevronRight, LogOut } from "lucide-react";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { brandById } from "@/lib/brand-server";
import { isStudentEmail } from "@/lib/family-invites";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { quizStudent, studentQuizzes, type StudentQuizCard } from "@/lib/quiz-server";
import { friendlyTime, localDate } from "@/lib/time";
import { studentSignOut } from "@/app/s/[slug]/student/actions";
import { LaptopTimeout } from "./laptop-timeout";
import { isStudentTab, type StudentTab } from "@/lib/assignments";
import { portalStudent } from "@/lib/teach-server";
import { cbtStudent, studentTests, type StudentTest } from "@/lib/cbt-server";
import { PortalTab, StudentTabs, TestList } from "./portal";

export const metadata: Metadata = { title: "My day", robots: { index: false, follow: false } };

type Me = {
  first_name: string; last_name: string; admission_no: string; class_name: string | null; school_name: string; school_id: string;
  timezone: string; resumption_time: string; school_status: string; days: { date: string; in: string | null; out: string | null }[];
};

const dayName = (date: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));

/** Today stays phone-width; the portal's other tabs use the laptop's width. */
async function MyDayFor({ searchParams }: { searchParams: Promise<{ tab?: string; term?: string }> }) {
  const { tab, term } = await searchParams;
  const wide = isStudentTab(tab) && tab !== "today";
  return <div className={wide ? "" : "mx-auto max-w-md"}><MyDay tab={tab} term={term} /></div>;
}

async function MyDay({ tab: asked, term }: { tab: string | undefined; term?: string }) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user || !isStudentEmail(auth.user.email)) redirect("/student");
  const { data } = await supabase.rpc("student_me", { p_days: 90 });
  const me = data as Me | null;
  if (!me) {
    return (
      <div className="surface rounded-xl p-6 text-center">
        <p className="font-medium text-ink">Your login isn&apos;t active.</p>
        <p className="mt-1 text-sm text-muted-foreground">Ask your teacher.</p>
        <SignOut />
      </div>
    );
  }
  const brand = await brandById(me.school_id);
  const admin = createAdminClient();
  const quizMe = await quizStudent(admin, auth.user.id);
  const quizzes = quizMe ? await studentQuizzes(admin, quizMe) : [];
  const [portal, cbt] = await Promise.all([portalStudent(admin, auth.user.id), cbtStudent(admin, auth.user.id)]);
  const tab: StudentTab = portal && isStudentTab(asked) && (asked !== "tests" || cbt) ? asked : "today";
  const tests = cbt && tab === "today" ? (await studentTests(admin, cbt)).filter((x) => x.state === "open" || x.state === "in_progress" || x.state === "upcoming" || (!portal && x.state === "done")).slice(0, 5) : [];
  const today = localDate(new Date(), me.timezone);
  const t = me.days.find((d) => d.date === today);
  const late = (iso: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: me.timezone }).format(new Date(iso)) > me.resumption_time.slice(0, 5);
  const inSchool = me.days.filter((d) => d.in);
  const onTime = inSchool.filter((d) => !late(d.in!)).length;

  return (
    <>
      <BrandStyle brand={brand} />
      <header className="mb-6 flex items-center gap-3 print:hidden">
        {brand && <SchoolLogo brand={brand} className="size-10" />}
        <div className="min-w-0">
          <p className="truncate text-sm text-muted-foreground">{me.school_name}</p>
          <h1 className="truncate text-2xl font-semibold text-ink">Hello, {me.first_name}</h1>
        </div>
      </header>
      {portal && <StudentTabs tab={tab} tests={!!cbt} />}
      {me.school_status === "suspended" && (
        <p role="status" className="mb-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950">TapIn is paused for your school at the moment.</p>
      )}
      {tab !== "today" && portal && <PortalTab tab={tab} student={portal} cbt={cbt} term={term} />}
      {tab === "today" && <>
      <section className="surface rounded-2xl p-5" aria-labelledby="today-h">
        <h2 id="today-h" className="text-sm font-medium text-muted-foreground">Today</h2>
        <p className="mt-1 text-xl font-semibold text-ink">
          {t?.in ? `You arrived at ${friendlyTime(t.in, me.timezone)}` : "You haven't tapped in today"}
        </p>
        {t?.out && <p className="mt-1 text-sm text-muted-foreground">You left at {friendlyTime(t.out, me.timezone)}</p>}
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div><dt className="text-muted-foreground">Class</dt><dd className="font-medium text-ink">{me.class_name ?? "—"}</dd></div>
          <div><dt className="text-muted-foreground">Admission no.</dt><dd className="font-medium tabular-nums text-ink">{me.admission_no}</dd></div>
        </dl>
      </section>

      {tests.length > 0 && <Tests tests={tests} timezone={me.timezone} more={!!portal} />}

      {quizMe && <Quizzes quizzes={quizzes} timezone={me.timezone} />}

      <section className="surface mt-4 rounded-2xl p-5" aria-labelledby="days-h">
        <h2 id="days-h" className="font-semibold text-ink">My attendance</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {inSchool.length} day{inSchool.length === 1 ? "" : "s"} in school in the last 90 days, {onTime} on time.
        </p>
        {inSchool.length > 0 && (
          <ul className="mt-4 divide-y divide-border">
            {inSchool.slice(0, 10).map((d) => (
              <li key={d.date} className="flex items-center justify-between py-2.5 text-sm">
                <span className="text-ink">{dayName(d.date)}</span>
                <span className="tabular-nums text-muted-foreground">
                  {friendlyTime(d.in!, me.timezone)}{d.out ? ` – ${friendlyTime(d.out, me.timezone)}` : ""}
                  {late(d.in!) && <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-900">Late</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      </>}
      <SignOut />
      <LaptopTimeout />
    </>
  );
}

function Quizzes({ quizzes, timezone }: { quizzes: StudentQuizCard[]; timezone: string }) {
  return (
    <section className="surface mt-4 rounded-2xl p-5" aria-labelledby="quiz-h">
      <h2 id="quiz-h" className="font-semibold text-ink">Today&apos;s quizzes</h2>
      {quizzes.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">No quizzes yet today. They arrive after your lessons.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {quizzes.map((q) => (
            <li key={q.id}>
              <Link href={`/my-day/quiz/${q.id}`} className={`flex min-h-16 items-center gap-3 rounded-xl border-2 px-4 py-3 ${q.state === "open" ? "border-brand bg-brand/5" : "border-border"}`}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-semibold text-ink">{q.subject}</span>
                  <span className="block truncate text-sm text-muted-foreground">
                    {q.topic ?? "Today's lesson"} · {q.state === "open" ? `open until ${friendlyTime(q.closesAt, timezone)}` : q.state === "done" ? "done" : "closed"}
                  </span>
                </span>
                {q.state === "open" ? <span className="rounded-full bg-brand px-3 py-1 text-sm font-semibold text-white">Start</span>
                  : q.state === "done" ? <span className="text-base font-semibold tabular-nums text-ink">{q.score}/{q.total}</span>
                  : <span className="text-sm text-muted-foreground">Missed</span>}
                <ChevronRight className="size-5 text-muted-foreground" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Tests({ tests, timezone, more }: { tests: StudentTest[]; timezone: string; more: boolean }) {
  return (
    <section className="surface mt-4 rounded-2xl p-5" aria-labelledby="tests-h">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 id="tests-h" className="font-semibold text-ink">Tests</h2>
        {more && <Link href="/my-day?tab=tests" className="text-sm font-medium text-brand">All tests</Link>}
      </div>
      <TestList tests={tests} tz={timezone} />
    </section>
  );
}

function SignOut() {
  return (
    <form action={studentSignOut} className="mt-6 print:hidden">
      <Button type="submit" variant="outline" className="h-12 w-full text-base"><LogOut className="size-5" aria-hidden /> Sign out</Button>
    </form>
  );
}

/** A signed-in student's own page: their class, today's arrival and their attendance. Nothing about anyone else. */
export default function MyDayPage({ searchParams }: { searchParams: Promise<{ tab?: string; term?: string }> }) {
  return (
    <main id="main" className="canvas min-h-dvh px-4 py-8">
      <div className="mx-auto w-full max-w-4xl">
        <Suspense fallback={<div className="mx-auto max-w-md space-y-4"><Skeleton className="h-16" /><Skeleton className="h-40" /><Skeleton className="h-60" /></div>}><MyDayFor searchParams={searchParams} /></Suspense>
        <div className="mt-10 flex justify-center print:hidden"><PoweredBy /></div>
      </div>
    </main>
  );
}
