import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyTime } from "@/lib/time";
import { percent } from "@/lib/quiz";
import { quizDetail } from "@/lib/quiz-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { canSeeQuiz } from "../access";
import { SendToMore } from "../forms";

export const metadata: Metadata = { title: "Quiz results" };
const LETTERS = ["A", "B", "C", "D"];

export default async function QuizDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSchoolArea("quiz");
  await requireFeature(user.schoolId, "daily_quiz");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = createAdminClient();
  const q = await quizDetail(db, user.schoolId, id);
  if (!q) notFound();
  const { data: refs } = await db.from("quizzes").select("staff_id, class_id, subject_id").eq("id", id).single();
  if (!refs || !(await canSeeQuiz(db, user, refs))) notFound();
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).maybeSingle();
  const tz = (school?.timezone as string | undefined) ?? "Africa/Lagos";
  const open = new Date(q.closes_at) > new Date();
  const { data: rest } = open && q.notSent > 0 && refs.class_id
    ? await db.from("students").select("id, first_name, last_name").eq("school_id", user.schoolId).eq("class_id", refs.class_id).eq("status", "active").order("last_name")
    : { data: [] };
  const sent = new Set(q.students.map((s) => s.id));
  const absent = (rest ?? []).filter((s) => !sent.has(s.id as string)).map((s) => ({ id: s.id as string, name: `${s.first_name} ${s.last_name}` }));

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2 -ml-2"><Link href="/quiz"><ArrowLeft className="size-4" aria-hidden /> Quizzes</Link></Button>
      <PageHeader title={`${q.subject_name} · ${q.class_name}`} description={`${q.topic ?? "No topic"} · sent ${friendlyTime(q.released_at, tz)} · ${open ? `open until ${friendlyTime(q.closes_at, tz)}` : "closed"}`}>
        {q.needs_revision && <Badge variant="secondary" className="bg-amber-100 text-amber-900">Needs revision</Badge>}
      </PageHeader>

      <dl className="mb-6 grid grid-cols-3 gap-3">
        <div className="surface rounded-xl p-4"><dt className="text-xs text-muted-foreground">Class average</dt><dd className="mt-1 text-2xl font-semibold tabular-nums text-ink">{q.average == null ? "–" : `${Math.round(q.average)}%`}</dd></div>
        <div className="surface rounded-xl p-4"><dt className="text-xs text-muted-foreground">Done</dt><dd className="mt-1 text-2xl font-semibold tabular-nums text-ink">{q.attempts} of {q.recipients}</dd></div>
        <div className="surface rounded-xl p-4"><dt className="text-xs text-muted-foreground">Not attempted</dt><dd className="mt-1 text-2xl font-semibold tabular-nums text-ink">{Math.max(0, q.recipients - q.attempts)}</dd></div>
      </dl>
      {q.needs_revision && (
        <p role="status" className="mb-6 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950">
          The class averaged under 50%. &ldquo;{q.topic}&rdquo; shows as <span className="font-semibold">needs revision</span> on your next lesson with {q.class_name}.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <section className="surface rounded-xl p-5" aria-labelledby="hard-h">
          <h2 id="hard-h" className="font-semibold text-ink">Questions, hardest first</h2>
          <ol className="mt-4 space-y-4">
            {q.questions.map((x) => (
              <li key={x.id} className="rounded-lg border border-border p-4 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <p className="font-medium text-ink">{x.body}</p>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">{x.answered ? `${percent(x.right, x.answered)}% right` : "No answers yet"}</span>
                </div>
                <ul className="mt-3 space-y-1.5">
                  {x.options.map((o, i) => {
                    const share = x.answered ? percent(x.picks[i] ?? 0, x.answered) : 0;
                    return (
                      <li key={i} className="flex items-center gap-2">
                        <span className="w-4 text-xs text-muted-foreground">{x.kind === "mc" ? LETTERS[i] : ""}</span>
                        <span className={`min-w-0 flex-1 truncate ${i === x.answer ? "font-medium text-emerald-800" : "text-ink"}`}>{o}</span>
                        {i === x.answer && <Check className="size-4 text-emerald-700" aria-label="Right answer" />}
                        <span className="h-2 w-24 overflow-hidden rounded-full bg-muted" aria-hidden><span className={`block h-full ${i === x.answer ? "bg-emerald-600" : "bg-slate-400"}`} style={{ width: `${share}%` }} /></span>
                        <span className="w-14 text-right text-xs tabular-nums text-muted-foreground">{x.picks[i] ?? 0} picked</span>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
        </section>

        <aside className="space-y-6">
          <section className="surface rounded-xl p-5" aria-labelledby="students-h">
            <h2 id="students-h" className="mb-3 font-semibold text-ink">Students</h2>
            <ul className="divide-y divide-border text-sm">
              {[...q.students].sort((a, b) => Number(a.score == null) - Number(b.score == null) || (b.score ?? 0) - (a.score ?? 0)).map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0 truncate text-ink">{s.name}{s.reason === "added" && <span className="ml-1 text-xs text-muted-foreground">(sent later)</span>}</span>
                  <span className={`tabular-nums ${s.score == null ? "text-amber-800" : "font-medium text-ink"}`}>{s.score == null ? (open ? "Not yet" : "Missed") : `${s.score}/${s.total}`}</span>
                </li>
              ))}
              {q.students.length === 0 && <li className="py-2 text-muted-foreground">Nobody was marked in class during the lesson.</li>}
            </ul>
          </section>
          {open && absent.length > 0 && (
            <section className="surface rounded-xl p-5" aria-labelledby="more-h">
              <h2 id="more-h" className="font-semibold text-ink">Send to absent students</h2>
              <p className="mb-3 text-sm text-muted-foreground">They weren&apos;t in class for this lesson. They can still take it until it closes.</p>
              <SendToMore quizId={q.id} students={absent} />
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
