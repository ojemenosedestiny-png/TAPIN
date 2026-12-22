import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ClipboardList, Plus } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { brandById } from "@/lib/brand-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { canSeeClass, subjectsIn } from "@/lib/assignments";
import { classAssignments } from "@/lib/assignments-server";
import { classLessons, classReportData, myClasses, reportPeriod, teachRights } from "@/lib/teach-server";
import { SchoolLogo } from "@/components/brand/school-logo";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { COVERAGE_TEXT, COVERAGE_TONE } from "@/components/teach/teach-nav";
import { ClassStudentLogins } from "@/app/(dashboard)/students/class-student-logins";
import { PrintButton } from "@/app/(dashboard)/reports/print-button";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Class" };

const TABS = [
  { key: "assignments", label: "Assignments" },
  { key: "students", label: "Students" },
  { key: "lessons", label: "Lessons" },
  { key: "report", label: "Class report" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const dayText = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
const dueText = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });
const pctText = (v: number | null) => (v == null ? "—" : `${v}%`);
const th = "py-2 pr-3 text-left text-xs font-medium text-muted-foreground";
const td = "py-2 pr-3 tabular-nums";

export default async function TeachClassPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await requireSchoolArea("teach");
  await requireFeature(user.schoolId, "teacher_portal");
  const db = createAdminClient();
  const rights = await teachRights(db, user);
  if (!/^[0-9a-f-]{36}$/i.test(id) || !canSeeClass(rights, id)) notFound();
  const [{ data: cls }, { data: school }] = await Promise.all([
    db.from("classes").select("id, name").eq("id", id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
  ]);
  if (!cls) notFound();
  const tz = school?.timezone ?? "Africa/Lagos";
  const tab: Tab = TABS.some((t) => t.key === sp.tab) ? (sp.tab as Tab) : "assignments";
  const subjects = subjectsIn(rights, id);
  const mine = (await myClasses(db, user.schoolId, rights)).find((c) => c.id === id);
  const fullClass = subjects === null;
  const subjectLine = mine?.subjects === "all" ? "All subjects" : (mine?.subjects ?? []).map((s) => s.name).join(", ");

  return (
    <>
      <Link href="/teach" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink print:hidden"><ArrowLeft className="size-4" aria-hidden /> My teaching</Link>
      <PageHeader title={cls.name as string} description={`${mine?.students ?? 0} students · ${subjectLine}`}>
        {tab === "assignments" && (
          <Button asChild className="print:hidden"><Link href={`/teach/class/${id}/new`}><Plus className="size-4" aria-hidden /> Set an assignment</Link></Button>
        )}
      </PageHeader>
      <nav aria-label="Class" className="-mx-1 mb-6 flex gap-1 overflow-x-auto border-b border-border px-1 print:hidden">
        {TABS.map((t) => (
          <Link key={t.key} href={`/teach/class/${id}?tab=${t.key}`} aria-current={tab === t.key ? "page" : undefined}
            className={cn("-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium", tab === t.key ? "border-primary text-ink" : "border-transparent text-muted-foreground hover:text-ink")}>
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === "assignments" && <Assignments schoolId={user.schoolId} classId={id} subjects={subjects} tz={tz} />}
      {tab === "students" && <Students schoolId={user.schoolId} classId={id} full={fullClass} />}
      {tab === "lessons" && <Lessons schoolId={user.schoolId} classId={id} subjects={subjects} />}
      {tab === "report" && <Report schoolId={user.schoolId} classId={id} className={cls.name as string} subjects={subjects} subjectLine={subjectLine} tz={tz} />}
    </>
  );
}

async function Assignments({ schoolId, classId, subjects, tz }: { schoolId: string; classId: string; subjects: Set<string> | null; tz: string }) {
  const list = await classAssignments(createAdminClient(), schoolId, classId, subjects);
  const { count } = await createAdminClient().from("students").select("id", { count: "exact", head: true }).eq("school_id", schoolId).eq("class_id", classId).eq("status", "active");
  if (!list.length) {
    return <EmptyState icon={<ClipboardList className="size-5" />} title="No assignments yet" body="Set work for this class: students see it in their portal, hand it in with files, and you mark it here."
      action={<Button asChild><Link href={`/teach/class/${classId}/new`}><Plus className="size-4" aria-hidden /> Set an assignment</Link></Button>} />;
  }
  const now = new Date();
  return (
    <ul className="surface divide-y divide-border rounded-xl">
      {list.map((a) => {
        const past = new Date(a.due_at) < now;
        const toMark = a.handedIn - a.marked;
        return (
          <li key={a.id}>
            <Link href={`/teach/assignment/${a.id}`} className="flex flex-col gap-2 p-4 hover:bg-muted/40 sm:flex-row sm:items-center sm:gap-4">
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-ink">{a.title}</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">{a.subject} · {past ? "Was due" : "Due"} {dueText(a.due_at, tz)}{a.max_mark ? ` · out of ${a.max_mark}` : ""}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-sm">
                <span className="tabular-nums text-ink">{a.handedIn}/{count ?? 0} handed in</span>
                {toMark > 0 ? <Badge className="bg-amber-100 text-amber-900 hover:bg-amber-100">{toMark} to mark</Badge> : a.handedIn > 0 ? <Badge variant="outline">All marked</Badge> : null}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

async function Students({ schoolId, classId, full }: { schoolId: string; classId: string; full: boolean }) {
  const { data } = await createAdminClient().from("students").select("id, first_name, last_name, admission_no, login_id").eq("school_id", schoolId).eq("class_id", classId).eq("status", "active").order("first_name").limit(200);
  const list = data ?? [];
  if (!list.length) return <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No students in this class yet.</p>;
  const withLogin = list.filter((s) => s.login_id).length;
  return (
    <div className="space-y-4">
      {full && (
        <div className="surface flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-medium text-ink">Student logins</p>
            <p className="text-sm text-muted-foreground">{withLogin} of {list.length} have a login. Send set-password links to the parents of those who don&apos;t.</p>
          </div>
          <ClassStudentLogins classId={classId} />
        </div>
      )}
      <ul className="surface grid divide-y divide-border rounded-xl sm:grid-cols-2 sm:divide-y-0">
        {list.map((s) => (
          <li key={s.id as string} className="flex items-center justify-between gap-3 border-border px-4 py-3 sm:border-b">
            <span className="min-w-0">
              <span className="block truncate font-medium text-ink">{s.first_name as string} {s.last_name as string}</span>
              <span className="block text-xs tabular-nums text-muted-foreground">{s.admission_no as string}</span>
            </span>
            {full && (s.login_id ? <Badge variant="outline">Has a login</Badge> : <span className="text-xs text-muted-foreground">No login yet</span>)}
          </li>
        ))}
      </ul>
    </div>
  );
}

async function Lessons({ schoolId, classId, subjects }: { schoolId: string; classId: string; subjects: Set<string> | null }) {
  const lessons = await classLessons(createAdminClient(), schoolId, classId, subjects, 40);
  if (!lessons.length) return <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No lessons recorded for this class yet.</p>;
  return (
    <ul className="surface divide-y divide-border rounded-xl">
      {lessons.map((l) => (
        <li key={l.id} className="flex flex-col gap-1 p-4 sm:flex-row sm:items-center sm:gap-4">
          <span className="w-28 shrink-0 text-xs text-muted-foreground">{dayText(l.date)}</span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-ink">{l.subject_name}</span>
            <span className="block text-sm text-muted-foreground">{l.topic ? `Week ${l.week_no}: ${l.topic}` : "No scheme topic recorded"}</span>
          </span>
          {l.coverage && <span className={cn("w-fit shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", COVERAGE_TONE[l.coverage])}>{COVERAGE_TEXT[l.coverage]}</span>}
        </li>
      ))}
    </ul>
  );
}

async function Report({ schoolId, classId, className, subjects, subjectLine, tz }: { schoolId: string; classId: string; className: string; subjects: Set<string> | null; subjectLine: string; tz: string }) {
  const db = createAdminClient();
  const today = localDate(new Date(), tz);
  const [period, brand] = await Promise.all([reportPeriod(db, schoolId, today), brandById(schoolId)]);
  const { rows, average } = await classReportData(db, schoolId, classId, subjects, period);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <p className="text-sm text-muted-foreground">{period.label}: {dayText(period.from)} to {dayText(period.to)}{subjects ? ` · ${subjectLine}` : ""}</p>
        <PrintButton />
      </div>
      <section className="surface rounded-xl p-5 print:border-0 print:p-0 print:shadow-none">
        <header className="mb-4 hidden items-center gap-3 print:flex">
          {brand && <SchoolLogo brand={brand} className="size-12" />}
          <div>
            <p className="text-lg font-semibold">{brand?.name}</p>
            <p className="text-sm">Class report: {className} · {period.label} ({dayText(period.from)} to {dayText(period.to)}){subjects ? ` · ${subjectLine}` : ""}</p>
          </div>
        </header>
        <dl className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Attendance" value={pctText(average.attendance)} />
          <Stat label="Quiz average" value={pctText(average.quizAverage)} note={`${average.quizzes} quizzes taken`} />
          <Stat label="Handed in" value={average.set ? `${Math.round((average.handedIn / average.set) * 100)}%` : "—"} note={`${average.handedIn} of ${average.set}`} />
          <Stat label="Assignment marks" value={pctText(average.markAverage)} />
        </dl>
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">No students in this class.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="border-b border-border">
                <tr><th className={th}>Student</th><th className={th}>Attendance</th><th className={th}>Quiz average</th><th className={th}>Handed in</th><th className={th}>Marks</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-3 font-medium text-ink">{r.name}</td>
                    <td className={cn(td, r.attendance != null && r.attendance < 80 && "text-red-700")}>{pctText(r.attendance)}</td>
                    <td className={cn(td, r.quizAverage != null && r.quizAverage < 50 && "text-red-700")}>{pctText(r.quizAverage)}{r.quizzes ? <span className="text-xs text-muted-foreground"> ({r.quizzes})</span> : null}</td>
                    <td className={td}>{r.set ? `${r.handedIn}/${r.set}` : "—"}</td>
                    <td className={td}>{pctText(r.markAverage)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-4 text-xs text-muted-foreground">Attendance counts the days anyone in the class tapped in at the gate. Red: attendance under 80% or a quiz average under 50%.</p>
      </section>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums text-ink">{value}</dd>
      {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}
