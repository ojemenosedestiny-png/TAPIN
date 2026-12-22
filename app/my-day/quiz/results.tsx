import { Check, X } from "lucide-react";
import type { ResultItem } from "@/lib/quiz";
import { percent } from "@/lib/quiz";

const LETTERS = ["A", "B", "C", "D"];

function cheer(score: number, total: number): string {
  const p = percent(score, total);
  if (p === 100) return "Brilliant! Every answer right.";
  if (p >= 80) return "Great work!";
  if (p >= 50) return "Good try. Read the explanations below.";
  return "Keep going. Read the explanations below and ask your teacher.";
}

/** The student's score and each question with the right answer and why, straight after they finish. */
export function QuizResults({ score, total, results }: { score: number; total: number; results: ResultItem[] }) {
  return (
    <div className="space-y-5">
      <section className="surface rounded-2xl p-6 text-center" aria-labelledby="score-h">
        <h2 id="score-h" className="text-sm font-medium text-muted-foreground">Your score</h2>
        <p className="mt-1 text-5xl font-bold tabular-nums text-ink">{score}<span className="text-3xl text-muted-foreground">/{total}</span></p>
        <p className="mt-2 text-lg font-medium text-ink">{cheer(score, total)}</p>
      </section>
      <ol className="space-y-4">
        {results.map((r, n) => (
          <li key={r.id} className={`surface rounded-2xl border-l-4 p-5 ${r.correct ? "border-l-emerald-500" : "border-l-amber-500"}`}>
            <p className="flex items-start gap-2 text-lg font-semibold text-ink">
              {r.correct ? <Check className="mt-1 size-5 shrink-0 text-emerald-600" aria-label="Right" /> : <X className="mt-1 size-5 shrink-0 text-amber-600" aria-label="Not right" />}
              <span><span className="sr-only">Question {n + 1}: </span>{r.body}</span>
            </p>
            {r.image && (
              // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link
              <img src={r.image} alt="" className="mt-3 max-h-48 rounded-lg" />
            )}
            <ul className="mt-3 space-y-2">
              {r.options.map((o, i) => (
                <li key={i} className={`flex items-center gap-3 rounded-xl px-3 py-2 text-base ${i === r.answer ? "bg-emerald-50 font-semibold text-emerald-900" : i === r.chosen ? "bg-amber-50 text-amber-950" : "text-muted-foreground"}`}>
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white text-sm font-semibold ring-1 ring-border">{r.options.length === 2 ? o.charAt(0) : LETTERS[i]}</span>
                  <span className="min-w-0 flex-1">{o}</span>
                  {i === r.answer && <span className="text-sm">Right answer</span>}
                  {i === r.chosen && i !== r.answer && <span className="text-sm">Your answer</span>}
                </li>
              ))}
            </ul>
            {r.chosen == null && <p className="mt-2 text-sm text-amber-900">You didn&apos;t answer this one.</p>}
            {r.explanation && <p className="mt-3 rounded-xl bg-muted/60 px-3 py-2 text-base text-ink">{r.explanation}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

