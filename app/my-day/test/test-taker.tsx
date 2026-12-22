"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, CloudOff, Timer } from "lucide-react";
import { clock, LETTERS } from "@/lib/cbt";
import type { ShownCbtQuestion } from "@/lib/cbt-server";
import { cn } from "@/lib/utils";
import { finishTest, leftTest, saveTestAnswer, startTest } from "./actions";

/** The intro's start button. */
export function StartTest({ testId, minutes }: { testId: string; minutes: number }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-3">
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-base text-red-800">{error}</p>}
      <button type="button" disabled={pending} onClick={() => start(async () => {
        setError(null);
        const r = await startTest(testId);
        if (!r.ok) return setError(r.error);
        router.refresh();
      })} className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-brand text-lg font-semibold text-white disabled:opacity-60">
        <Timer className="size-5" aria-hidden /> {pending ? "Starting…" : `Start: the ${minutes}-minute clock begins`}
      </button>
    </div>
  );
}

type Save = "idle" | "saving" | "saved" | "failed";

/** One question at a time with a map of all of them; every pick is saved at once; the clock is the server's. */
export function TestTaker({ sittingId, deadline, questions }: { sittingId: string; deadline: string; questions: ShownCbtQuestion[] }) {
  const router = useRouter();
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number | null>>(() => Object.fromEntries(questions.map((q) => [q.id, q.chosen])));
  const [save, setSave] = useState<Save>("idle");
  const [left, setLeft] = useState(() => new Date(deadline).getTime() - Date.now());
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const finished = useRef(false);
  const queue = useRef(Promise.resolve());

  const done = useCallback(() => { finished.current = true; router.refresh(); }, [router]);

  const finish = useCallback(() => start(async () => {
    setError(null);
    await queue.current;
    const r = await finishTest(sittingId);
    if (!r.ok) return setError(r.error);
    done();
  }), [sittingId, done]);

  // The clock: ticks from the server's deadline; at zero, hands in.
  useEffect(() => {
    const end = new Date(deadline).getTime();
    const t = setInterval(() => {
      const ms = end - Date.now();
      setLeft(ms);
      if (ms <= 0 && !finished.current) { finished.current = true; clearInterval(t); finish(); }
    }, 1000);
    return () => clearInterval(t);
  }, [deadline, finish]);

  // Switching away is noted for the teacher; nothing is blocked.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden" && !finished.current) void leftTest(sittingId); };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [sittingId]);

  const pick = (qid: string, i: number) => {
    const value = answers[qid] === i ? null : i;
    setAnswers((a) => ({ ...a, [qid]: value }));
    setChecking(false);
    setSave("saving");
    queue.current = queue.current.then(async () => {
      const r = await saveTestAnswer(sittingId, qid, value).catch(() => ({ ok: false as const, error: "Couldn't reach the school." }));
      if (!r.ok) { setSave("failed"); setError(r.error); return; }
      if (r.status === "time_up" || r.status === "done") { done(); return; }
      setSave("saved"); setError(null);
    });
  };

  const q = questions[at];
  if (!q) return null;
  const answered = Object.values(answers).filter((v) => v != null).length;
  const last = at === questions.length - 1;
  const low = left < 60_000;

  return (
    <div className="space-y-5">
      <div className={cn("sticky top-2 z-10 flex items-center justify-between gap-3 rounded-2xl px-4 py-3 shadow-sm ring-1", low ? "bg-red-50 ring-red-200" : "bg-card ring-border")}>
        <p className={cn("flex items-center gap-2 text-xl font-semibold tabular-nums", low ? "text-red-800" : "text-ink")} role="timer" aria-live={low ? "assertive" : "off"} aria-label={`Time left ${clock(left)}`} suppressHydrationWarning>
          <Timer className="size-5" aria-hidden /> {clock(left)}
        </p>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {save === "saving" ? "Saving…" : save === "failed" ? <span className="inline-flex items-center gap-1 text-red-700"><CloudOff className="size-4" aria-hidden /> Not saved</span>
            : save === "saved" ? <span className="inline-flex items-center gap-1"><Check className="size-4" aria-hidden /> Saved</span> : null}
          <span className="ml-3 tabular-nums">{answered}/{questions.length} answered</span>
        </p>
      </div>

      <section className="surface rounded-2xl p-6" aria-labelledby={`q-${q.id}`}>
        <p className="mb-2 text-base font-medium text-muted-foreground">Question {at + 1} of {questions.length}</p>
        <h2 id={`q-${q.id}`} className="whitespace-pre-line text-2xl font-semibold leading-snug text-ink">{q.body}</h2>
        {q.image && (
          // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link
          <img src={q.image} alt="" className="mt-4 max-h-72 w-full rounded-xl object-contain" />
        )}
        <div role="radiogroup" aria-labelledby={`q-${q.id}`} className="mt-6 grid gap-3">
          {q.options.map((o, i) => {
            const on = answers[q.id] === i;
            const tf = q.options.length === 2 && q.options[0] === "True" && q.options[1] === "False";
            return (
              <button key={i} type="button" role="radio" aria-checked={on} onClick={() => pick(q.id, i)}
                className={cn("flex min-h-16 items-center gap-4 rounded-2xl border-2 px-4 py-3 text-left text-lg font-medium transition-colors", on ? "border-brand bg-brand/10 text-ink" : "border-border bg-card text-ink hover:border-brand/50")}>
                <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-full text-base font-bold", on ? "bg-brand text-white" : "bg-muted text-ink")}>{tf ? o.charAt(0) : LETTERS[i]}</span>
                <span className="min-w-0 flex-1">{o}</span>
              </button>
            );
          })}
        </div>
        {answers[q.id] != null && <p className="mt-3 text-sm text-muted-foreground">Tap your answer again to clear it.</p>}
      </section>

      {checking && (
        <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-base text-amber-950">
          {answered < questions.length ? `You haven't answered ${questions.length - answered} question${questions.length - answered === 1 ? "" : "s"}. ` : ""}Once you finish you can&apos;t change your answers. Finish now?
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
          <button type="button" onClick={() => { setAt(at + 1); setChecking(false); }} className="flex h-14 flex-1 items-center justify-center gap-2 rounded-2xl bg-brand text-lg font-semibold text-white">
            Next <ArrowRight className="size-5" aria-hidden />
          </button>
        ) : (
          <button type="button" disabled={pending} onClick={() => (checking ? finish() : setChecking(true))}
            className="flex h-14 flex-1 items-center justify-center rounded-2xl bg-brand text-lg font-semibold text-white disabled:opacity-60">
            {pending ? "Marking…" : checking ? "Yes, finish" : "Finish"}
          </button>
        )}
      </div>

      <nav aria-label="All questions" className="surface rounded-2xl p-4">
        <p className="mb-2 text-sm font-medium text-muted-foreground">Jump to a question</p>
        <ol className="grid grid-cols-8 gap-2 sm:grid-cols-10">
          {questions.map((x, i) => (
            <li key={x.id}>
              <button type="button" onClick={() => { setAt(i); setChecking(false); }} aria-current={i === at ? "step" : undefined}
                aria-label={`Question ${i + 1}${answers[x.id] != null ? ", answered" : ""}`}
                className={cn("flex h-10 w-full items-center justify-center rounded-lg text-sm font-semibold tabular-nums",
                  i === at ? "bg-brand text-white" : answers[x.id] != null ? "bg-brand/15 text-ink" : "bg-muted text-muted-foreground")}>
                {i + 1}
              </button>
            </li>
          ))}
        </ol>
        {!last && <button type="button" onClick={() => { setAt(questions.length - 1); setChecking(true); }} className="mt-3 text-sm font-medium text-brand">Finish early</button>}
      </nav>
    </div>
  );
}
