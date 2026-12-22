"use client";

import { useState, useTransition } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type { ShownQuestion } from "@/lib/quiz";
import type { StudentQuizView } from "@/lib/quiz-server";
import { submitMyQuiz } from "./actions";
import { QuizResults } from "./results";

const LETTERS = ["A", "B", "C", "D"];

/** One question at a time, big buttons; the score and explanations as soon as they finish. */
export function QuizTaker({ quizId, questions }: { quizId: string; questions: ShownQuestion[] }) {
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<Extract<StudentQuizView, { mode: "done" }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [pending, start] = useTransition();

  if (result) return <QuizResults score={result.score} total={result.total} results={result.results} />;
  const q = questions[at];
  if (!q) return null;
  const last = at === questions.length - 1;
  const answered = Object.keys(answers).length;
  const letters = q.kind === "tf" ? q.options.map((o) => o.charAt(0)) : LETTERS;

  const finish = () => start(async () => {
    setError(null);
    const r = await submitMyQuiz(quizId, answers);
    if (!r.ok) return setError(r.error);
    if (r.view.mode === "done") { setResult(r.view); window.scrollTo({ top: 0 }); }
    else setError("This quiz has closed.");
  });

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-base font-medium text-muted-foreground">Question {at + 1} of {questions.length}</p>
        <ol className="flex gap-1.5" aria-label="Your progress">
          {questions.map((x, i) => (
            <li key={x.id}>
              <button type="button" onClick={() => { setAt(i); setChecking(false); }} aria-label={`Question ${i + 1}${answers[x.id] != null ? ", answered" : ""}`} aria-current={i === at ? "step" : undefined}
                className={`block size-3.5 rounded-full ${i === at ? "bg-brand ring-2 ring-brand/30 ring-offset-2" : answers[x.id] != null ? "bg-brand/60" : "bg-muted-foreground/25"}`} />
            </li>
          ))}
        </ol>
      </div>

      <section className="surface rounded-2xl p-6" aria-labelledby={`q-${q.id}`}>
        <h2 id={`q-${q.id}`} className="text-2xl font-semibold leading-snug text-ink">{q.body}</h2>
        {q.image && (
          // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link
          <img src={q.image} alt="" className="mt-4 max-h-64 w-full rounded-xl object-contain" />
        )}
        <div role="radiogroup" aria-labelledby={`q-${q.id}`} className="mt-6 grid gap-3">
          {q.options.map((o, i) => {
            const on = answers[q.id] === i;
            return (
              <button key={i} type="button" role="radio" aria-checked={on}
                onClick={() => { setAnswers((a) => ({ ...a, [q.id]: i })); setChecking(false); }}
                className={`flex min-h-16 items-center gap-4 rounded-2xl border-2 px-4 py-3 text-left text-lg font-medium transition-colors ${on ? "border-brand bg-brand/10 text-ink" : "border-border bg-card text-ink hover:border-brand/50"}`}>
                <span className={`flex size-10 shrink-0 items-center justify-center rounded-full text-base font-bold ${on ? "bg-brand text-white" : "bg-muted text-ink"}`}>{letters[i]}</span>
                <span className="min-w-0 flex-1">{o}</span>
              </button>
            );
          })}
        </div>
      </section>

      {checking && answered < questions.length && (
        <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-base text-amber-950">
          You haven&apos;t answered {questions.length - answered} question{questions.length - answered === 1 ? "" : "s"}. You only get one go. Finish anyway?
        </p>
      )}
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-base text-red-800">{error}</p>}

      <div className="flex gap-3">
        {at > 0 && (
          <button type="button" onClick={() => { setAt(at - 1); setChecking(false); }} className="flex h-14 items-center gap-2 rounded-2xl border-2 border-border px-5 text-lg font-medium text-ink">
            <ArrowLeft className="size-5" aria-hidden /> Back
          </button>
        )}
        {!last ? (
          <button type="button" onClick={() => setAt(at + 1)} className="flex h-14 flex-1 items-center justify-center gap-2 rounded-2xl bg-brand text-lg font-semibold text-white">
            Next <ArrowRight className="size-5" aria-hidden />
          </button>
        ) : (
          <button type="button" disabled={pending}
            onClick={() => (answered < questions.length && !checking ? setChecking(true) : finish())}
            className="flex h-14 flex-1 items-center justify-center rounded-2xl bg-brand text-lg font-semibold text-white disabled:opacity-60">
            {pending ? "Marking…" : checking && answered < questions.length ? "Yes, finish" : "Finish and see my score"}
          </button>
        )}
      </div>
    </div>
  );
}
