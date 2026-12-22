"use client";

import { useActionState, useState } from "react";
import { Download, Pencil, Plus, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError, useActionFeedback, type ActionState } from "@/components/forms/field";
import { LETTERS, MAX_OPTIONS } from "@/lib/cbt";
import { copyQuizQuestionsAction, importQuestionsAction, saveQuestionAction } from "../actions";
import { cn } from "@/lib/utils";

const textarea = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

type Q = { id: string; kind: "mc" | "tf"; body: string; options: string[]; answer: number; image: string | null };

/** Adds a question, or edits one (pass `q`). */
export function QuestionForm({ testId, q, onDone }: { testId: string; q?: Q; onDone?: () => void }) {
  const [kind, setKind] = useState<"mc" | "tf">(q?.kind ?? "mc");
  const [count, setCount] = useState(Math.max(4, q?.kind === "mc" ? q.options.length : 4));
  const [answer, setAnswer] = useState<number>(q?.answer ?? -1);
  const [key, setKey] = useState(0);
  const [state, action, pending] = useActionState<ActionState, FormData>(async (prev, fd) => {
    const r = await saveQuestionAction(prev, fd);
    if (r.ok) { if (q) onDone?.(); else { setKey((k) => k + 1); setAnswer(-1); } }
    return r;
  }, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <form key={key} action={action} className="space-y-3">
      <FormError state={state} />
      <input type="hidden" name="test_id" value={testId} />
      {q && <input type="hidden" name="question_id" value={q.id} />}
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="answer" value={answer} />
      <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm" role="radiogroup" aria-label="Question type">
        {(["mc", "tf"] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => { setKind(k); setAnswer(-1); }}
            className={cn("flex-1 rounded-md px-3 py-1.5 font-medium", kind === k ? "bg-card text-ink shadow-sm" : "text-muted-foreground")}>
            {k === "mc" ? "Multiple choice" : "True or false"}
          </button>
        ))}
      </div>
      <div className="space-y-1">
        <Label htmlFor={`body-${q?.id ?? "new"}`}>Question</Label>
        <textarea id={`body-${q?.id ?? "new"}`} name="body" rows={2} maxLength={1000} required className={textarea} defaultValue={q?.body} aria-invalid={!!e.body} />
        {e.body && <p className="text-sm text-red-700">{e.body}</p>}
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium text-ink">{kind === "mc" ? "Options: tick the right one" : "The right answer"}</legend>
        {kind === "tf" ? (
          <div className="flex gap-2">
            {["True", "False"].map((o, i) => (
              <label key={o} className={cn("flex flex-1 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm", answer === i ? "border-emerald-500 bg-emerald-50" : "border-border")}>
                <input type="radio" name="tf" checked={answer === i} onChange={() => setAnswer(i)} /> {o}
              </label>
            ))}
          </div>
        ) : (
          <>
            {Array.from({ length: count }, (_, i) => (
              <div key={i} className="flex items-center gap-2">
                <input type="radio" name="mc" aria-label={`Option ${LETTERS[i]} is right`} checked={answer === i} onChange={() => setAnswer(i)} className="size-4" />
                <span className="w-5 text-sm font-medium text-muted-foreground">{LETTERS[i]}</span>
                <Input name={`option_${i}`} maxLength={300} defaultValue={q?.kind === "mc" ? q.options[i] ?? "" : ""} aria-label={`Option ${LETTERS[i]}`} className={cn(answer === i && "border-emerald-500")} />
              </div>
            ))}
            {count < MAX_OPTIONS && <Button type="button" variant="ghost" size="sm" onClick={() => setCount(count + 1)}><Plus className="size-4" aria-hidden /> Another option</Button>}
          </>
        )}
        {(e.options || e.answer) && <p className="text-sm text-red-700">{e.options ?? e.answer}</p>}
      </fieldset>
      <div className="space-y-1">
        <Label htmlFor={`img-${q?.id ?? "new"}`}>Picture <span className="font-normal text-muted-foreground">(optional, up to 3 MB)</span></Label>
        <input id={`img-${q?.id ?? "new"}`} type="file" name="image" accept="image/jpeg,image/png,image/webp" className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-sm file:font-medium" />
        {q?.image && <label className="flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" name="remove_image" /> Remove the current picture</label>}
        {e.image && <p className="text-sm text-red-700">{e.image}</p>}
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || answer < 0}>{pending ? "Saving…" : q ? "Save question" : "Add question"}</Button>
        {q && <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>}
      </div>
      {answer < 0 && <p className="text-xs text-muted-foreground">Choose the right answer to save.</p>}
    </form>
  );
}

export function EditQuestion({ testId, q, n, locked, children }: { testId: string; q: Q; n: number; locked: boolean; children: React.ReactNode }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <div className="rounded-xl border border-brand/40 p-4"><QuestionForm testId={testId} q={q} onDone={() => setEditing(false)} /></div>;
  return (
    <div className="flex gap-3">
      <span className="w-6 shrink-0 pt-0.5 text-sm font-semibold tabular-nums text-muted-foreground">{n}.</span>
      <div className="min-w-0 flex-1">{children}</div>
      {!locked && <Button type="button" variant="ghost" size="icon" aria-label={`Edit question ${n}`} onClick={() => setEditing(true)}><Pencil className="size-4" aria-hidden /></Button>}
    </div>
  );
}

export function AddQuestion({ testId }: { testId: string }) {
  const [open, setOpen] = useState(false);
  if (!open) return <Button onClick={() => setOpen(true)}><Plus className="size-4" aria-hidden /> Add a question</Button>;
  return (
    <div className="surface rounded-xl p-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="font-medium text-ink">New question</p>
        <Button variant="ghost" size="icon" aria-label="Close" onClick={() => setOpen(false)}><X className="size-4" aria-hidden /></Button>
      </div>
      <QuestionForm testId={testId} />
    </div>
  );
}

export function QuestionImports({ testId, quiz }: { testId: string; quiz: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(importQuestionsAction, {});
  const [qState, qAction, qPending] = useActionState<ActionState, FormData>(copyQuizQuestionsAction, {});
  useActionFeedback(state);
  useActionFeedback(qState);
  return (
    <div className="surface space-y-3 rounded-xl p-4">
      <p className="text-sm font-medium text-ink">Add many at once</p>
      <form action={action} className="space-y-2">
        <input type="hidden" name="test_id" value={testId} />
        <p className="text-sm text-muted-foreground">Excel: one question per row with Question, Option A to Option D (up to F), and Answer (the letter).</p>
        <FormError state={state} />
        {state.errors?.file && <p className="text-sm text-red-700">{state.errors.file}</p>}
        <div className="flex flex-wrap gap-2">
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download, not a page */}
          <Button asChild variant="outline" size="sm"><a href="/tests/template" download><Download className="size-4" aria-hidden /> Template</a></Button>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-input bg-card px-3 py-1.5 text-sm font-medium shadow-xs hover:bg-muted">
            <Upload className="size-4" aria-hidden /> {pending ? "Uploading…" : "Upload"}
            <input type="file" name="file" accept=".xlsx" className="sr-only" disabled={pending} onChange={(e) => e.currentTarget.form?.requestSubmit()} />
          </label>
        </div>
      </form>
      {quiz && (
        <form action={qAction} className="space-y-2 border-t border-border pt-3">
          <input type="hidden" name="test_id" value={testId} />
          <p className="text-sm text-muted-foreground">Or copy this class and subject&apos;s approved daily-quiz questions.</p>
          <FormError state={qState} />
          <Button type="submit" variant="outline" size="sm" disabled={qPending}>{qPending ? "Copying…" : "Copy from the daily quiz"}</Button>
        </form>
      )}
    </div>
  );
}
