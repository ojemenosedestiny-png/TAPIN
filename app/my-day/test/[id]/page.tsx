import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Check, X } from "lucide-react";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { Skeleton } from "@/components/ui/skeleton";
import { brandById } from "@/lib/brand-server";
import { isStudentEmail } from "@/lib/family-invites";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { LETTERS } from "@/lib/cbt";
import { cbtStudent, sittingView, type ReviewItem } from "@/lib/cbt-server";
import { cn } from "@/lib/utils";
import { LaptopTimeout } from "../../laptop-timeout";
import { StartTest, TestTaker } from "../test-taker";

export const metadata: Metadata = { title: "Test", robots: { index: false, follow: false } };

const at = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "long", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });

async function Test({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user || !isStudentEmail(auth.user.email)) redirect("/student");
  const db = createAdminClient();
  const me = await cbtStudent(db, auth.user.id);
  if (!me) notFound();
  const [view, brand] = await Promise.all([sittingView(db, me, id), brandById(me.schoolId)]);
  if (!view) notFound();
  const t = view.test;
  return (
    <>
      <BrandStyle brand={brand} />
      {view.mode !== "take" && <Link href="/my-day?tab=tests" className="mb-4 inline-flex h-11 items-center gap-2 text-base font-medium text-brand"><ArrowLeft className="size-5" aria-hidden /> My day</Link>}
      <header className="mb-5">
        <p className="text-base text-muted-foreground">{t.subject} test</p>
        <h1 className="text-2xl font-semibold text-ink">{t.title}</h1>
      </header>

      {view.mode === "intro" && (
        <section className="surface space-y-5 rounded-2xl p-6">
          <dl className="grid grid-cols-2 gap-4 text-base">
            <div><dt className="text-sm text-muted-foreground">Time</dt><dd className="font-semibold text-ink">{t.minutes} minutes</dd></div>
            <div><dt className="text-sm text-muted-foreground">Questions</dt><dd className="font-semibold text-ink">{t.questionCount ?? "All"}</dd></div>
            <div className="col-span-2"><dt className="text-sm text-muted-foreground">{view.when === "upcoming" ? "Opens" : "Closes"}</dt><dd className="font-semibold text-ink">{at(view.when === "upcoming" ? t.opens_at : t.closes_at, me.timezone)}</dd></div>
          </dl>
          {t.instructions && <p className="whitespace-pre-line rounded-xl bg-muted/50 p-4 text-base leading-7 text-ink">{t.instructions}</p>}
          {view.when === "open" ? (
            <>
              <ul className="list-disc space-y-1 pl-5 text-base text-muted-foreground">
                <li>You get one go. Your answers save as you pick them.</li>
                <li>If the page closes, open it again: your answers and the clock carry on.</li>
                <li>When the clock reaches zero, the test is handed in for you.</li>
              </ul>
              <StartTest testId={t.id} minutes={t.minutes} />
            </>
          ) : <p className="rounded-xl bg-muted px-4 py-3 text-base text-ink">{view.when === "upcoming" ? "Come back when it opens." : "This test has closed."}</p>}
        </section>
      )}

      {view.mode === "take" && <TestTaker sittingId={view.sittingId} deadline={view.deadline} questions={view.questions} />}

      {view.mode === "done" && (
        <div className="space-y-5">
          <section className="surface rounded-2xl p-6 text-center">
            <p className="text-base text-muted-foreground">Your score</p>
            <p className="mt-1 text-5xl font-semibold tabular-nums text-ink">{view.score}<span className="text-3xl text-muted-foreground">/{view.total}</span></p>
            {view.total ? <p className="mt-1 text-lg font-medium text-ink">{Math.round(((view.score ?? 0) / view.total) * 100)}%</p> : null}
            {view.reviewLater && <p className="mt-3 text-sm text-muted-foreground">You can see the right answers here after the test closes on {at(t.closes_at, me.timezone)}.</p>}
          </section>
          {view.review && <Review items={view.review} />}
        </div>
      )}
      {view.mode !== "take" && <LaptopTimeout />}
    </>
  );
}

function Review({ items }: { items: ReviewItem[] }) {
  return (
    <ol className="space-y-3">
      {items.map((q, n) => (
        <li key={q.id} className="surface rounded-2xl p-5">
          <p className="flex items-start gap-2 text-lg font-semibold text-ink">
            <span className={cn("mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full", q.correct ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800")}>
              {q.correct ? <Check className="size-4" aria-label="Right" /> : <X className="size-4" aria-label="Wrong" />}
            </span>
            <span className="whitespace-pre-line">{n + 1}. {q.body}</span>
          </p>
          {q.image && /* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link */ <img src={q.image} alt="" className="mt-3 max-h-56 rounded-xl" />}
          <ul className="mt-3 space-y-1.5">
            {q.options.map((o, i) => (
              <li key={i} className={cn("flex items-center gap-3 rounded-xl px-3 py-2 text-base", i === q.answer ? "bg-emerald-50 font-medium text-emerald-950" : i === q.chosen ? "bg-red-50 text-red-900" : "text-muted-foreground")}>
                <span className="w-5 font-semibold">{LETTERS[i]}</span><span className="flex-1">{o}</span>
                {i === q.answer ? <span className="text-sm">Right answer</span> : i === q.chosen ? <span className="text-sm">Your answer</span> : null}
              </li>
            ))}
          </ul>
          {q.chosen == null && <p className="mt-2 text-sm text-muted-foreground">You didn&apos;t answer this one.</p>}
        </li>
      ))}
    </ol>
  );
}

/** A student's computer-based test: the intro, the timed sitting, then their score (and the answers once it closes, if the teacher allows). */
export default function TestPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main id="main" className="canvas min-h-dvh px-4 py-8">
      <div className="mx-auto w-full max-w-2xl">
        <Suspense fallback={<div className="space-y-4"><Skeleton className="h-10" /><Skeleton className="h-80" /></div>}><Test params={params} /></Suspense>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}
