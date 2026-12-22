import type { Metadata } from "next";
import Link from "next/link";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyTime, localDate } from "@/lib/time";
import { myStaffId } from "@/lib/lesson-loop-server";
import { quizList, quizSettings } from "@/lib/quiz-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { QuizSettingsForm } from "./forms";

export const metadata: Metadata = { title: "Quizzes" };

const day = (iso: string, tz: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: tz }).format(new Date(iso));
const SKIP_LABEL: Record<string, string> = { no_questions: "No approved questions for the week", no_scheme: "No scheme of work for the lesson" };

export default async function QuizzesPage() {
  const user = await requireSchoolArea("quiz");
  await requireFeature(user.schoolId, "daily_quiz");
  const db = createAdminClient();
  const admin = isAdminRole(user.role);
  const staffId = admin ? undefined : await myStaffId(db, user);
  const [{ data: school }, quizzes, settings, { data: skips }] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).maybeSingle(),
    quizList(db, user.schoolId, { staffId: admin ? undefined : staffId ?? null }),
    quizSettings(db, user.schoolId),
    admin
      ? db.from("quiz_skips").select("id, reason, recorded_at, lessons(class_name, subject_name)").eq("school_id", user.schoolId).order("recorded_at", { ascending: false }).limit(15)
      : Promise.resolve({ data: [] }),
  ]);
  const tz = (school?.timezone as string | undefined) ?? "Africa/Lagos";
  const now = new Date();
  const today = localDate(now, tz);

  return (
    <>
      <PageHeader title="Quizzes" description="After a lesson is tapped out as covered, its students get a 5-question quiz from the week's approved questions. Results come in here." />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="surface rounded-xl" aria-labelledby="list-h">
          <h2 id="list-h" className="border-b border-border px-5 py-4 font-semibold text-ink">{admin ? "All quizzes" : "Quizzes from your lessons"}</h2>
          {quizzes.length === 0 ? (
            <p className="px-5 py-6 text-sm text-muted-foreground">
              No quizzes yet. Approve questions for a week in the Scheme of work; the next lesson on that week sends its quiz when it&apos;s tapped out as covered.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {quizzes.map((q) => {
                const open = new Date(q.closes_at) > now;
                return (
                  <li key={q.id}>
                    <Link href={`/quiz/${q.id}`} className="block px-5 py-3 hover:bg-muted/50 sm:flex sm:items-center sm:gap-4">
                      <span className="block min-w-0 sm:flex-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate font-medium text-ink">{q.subject_name} · {q.class_name}</span>
                          {q.needs_revision && <Badge variant="secondary" className="shrink-0 bg-amber-100 text-amber-900">Needs revision</Badge>}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {localDate(q.released_at, tz) === today ? "Today" : day(q.released_at, tz)} · {q.topic ?? "No topic"}
                          {open ? ` · open until ${friendlyTime(q.closes_at, tz)}` : " · closed"}
                        </span>
                      </span>
                      <span className="mt-1 flex items-center gap-4 text-sm sm:mt-0">
                        <span className="tabular-nums text-muted-foreground">{q.attempts} of {q.recipients} done</span>
                        <span className="w-12 text-right font-semibold tabular-nums text-ink">{q.average == null ? "–" : `${Math.round(q.average)}%`}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className="space-y-6">
          {admin && (
            <section className="surface rounded-xl p-5" aria-labelledby="settings-h">
              <h2 id="settings-h" className="mb-3 font-semibold text-ink">Settings</h2>
              <QuizSettingsForm closesAt={settings.closes_at} parentsSee={settings.parents_see} />
            </section>
          )}
          {admin && (skips ?? []).length > 0 && (
            <section className="surface rounded-xl p-5" aria-labelledby="skips-h">
              <h2 id="skips-h" className="font-semibold text-ink">Lessons with no quiz</h2>
              <p className="mb-3 text-sm text-muted-foreground">Covered lessons that couldn&apos;t send one.</p>
              <ul className="space-y-2 text-sm">
                {(skips ?? []).map((s) => {
                  const l = s.lessons as unknown as { class_name: string; subject_name: string } | null;
                  return (
                    <li key={s.id as string}>
                      <span className="text-ink">{day(s.recorded_at as string, tz)} · {l?.subject_name ?? "Lesson"} · {l?.class_name ?? ""}</span>
                      <span className="block text-xs text-muted-foreground">{SKIP_LABEL[s.reason as string] ?? ""}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
