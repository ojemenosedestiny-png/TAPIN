import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { Skeleton } from "@/components/ui/skeleton";
import { brandById } from "@/lib/brand-server";
import { isStudentEmail } from "@/lib/family-invites";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { quizStudent, studentQuiz } from "@/lib/quiz-server";
import { LaptopTimeout } from "../../laptop-timeout";
import { QuizTaker } from "../quiz-taker";
import { QuizResults } from "../results";

export const metadata: Metadata = { title: "Quiz", robots: { index: false, follow: false } };

async function Quiz({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user || !isStudentEmail(auth.user.email)) redirect("/student");
  const db = createAdminClient();
  const me = await quizStudent(db, auth.user.id);
  if (!me) notFound();
  const view = await studentQuiz(db, me, id);
  if (!view) notFound();
  const brand = await brandById(me.schoolId);
  return (
    <>
      <BrandStyle brand={brand} />
      <Link href="/my-day" className="mb-4 inline-flex h-11 items-center gap-2 text-base font-medium text-brand"><ArrowLeft className="size-5" aria-hidden /> My day</Link>
      <header className="mb-5">
        <p className="text-base text-muted-foreground">{view.subject} quiz</p>
        <h1 className="text-2xl font-semibold text-ink">{view.topic ?? "Today's lesson"}</h1>
      </header>
      {view.mode === "take" ? <QuizTaker quizId={id} questions={view.questions} />
        : view.mode === "done" ? <QuizResults score={view.score} total={view.total} results={view.results} />
        : <p className="surface rounded-2xl p-6 text-lg text-ink">This quiz has closed.</p>}
      <LaptopTimeout />
    </>
  );
}

/** A student's quiz: one question at a time, then their score and the explanations. */
export default function QuizPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main id="main" className="canvas min-h-dvh px-4 py-8">
      <div className="mx-auto w-full max-w-2xl">
        <Suspense fallback={<div className="space-y-4"><Skeleton className="h-10" /><Skeleton className="h-80" /></div>}><Quiz params={params} /></Suspense>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}
