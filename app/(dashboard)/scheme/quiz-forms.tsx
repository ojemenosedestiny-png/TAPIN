"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, ImagePlus, Pencil, Sparkles, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormError, selectClass, useActionFeedback } from "@/components/forms/field";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { createClient } from "@/lib/supabase/client";
import { QUIZ_IMAGE_BYTES, TF_OPTIONS, type Question } from "@/lib/quiz";
import { deleteQuestion, finishQuizImage, generateQuiz, removeQuizImage, saveQuestion, setQuestionStatus, startQuizImage } from "./quiz-actions";

const inputClass =
  "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive";
const LETTERS = ["A", "B", "C", "D"];

export function GenerateQuestions({ weekId, ready }: { weekId: string; ready: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  if (!ready) return <p className="text-xs text-muted-foreground">Drafting with Claude isn&apos;t set up yet. You can add questions yourself.</p>;
  return (
    <div className="space-y-2">
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => start(async () => {
        setError(null);
        const r = await generateQuiz(weekId);
        if (r.errors) return setError(r.errors._form ?? "Couldn't draft questions.");
        toast.success(r.ok ?? "Drafts added.");
        router.refresh();
      })}>
        <Sparkles className="size-4" aria-hidden /> {pending ? "Writing 10 questions… (up to a minute)" : "Generate questions"}
      </Button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

export function ApproveAll({ weekId, ids }: { weekId: string; ids: string[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!ids.length) return null;
  return (
    <Button type="button" size="sm" disabled={pending} onClick={() => start(async () => {
      const r = await setQuestionStatus(weekId, ids, "approved");
      if (r.errors) toast.error(r.errors._form ?? "Couldn't approve.");
      else { toast.success(r.ok ?? "Approved."); router.refresh(); }
    })}>
      <Check className="size-4" aria-hidden /> {pending ? "Approving…" : `Approve all ${ids.length} drafts`}
    </Button>
  );
}

export function QuestionStatus({ weekId, id, status }: { weekId: string; id: string; status: "draft" | "approved" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const to = status === "draft" ? "approved" : "draft";
  return (
    <Button type="button" size="sm" variant={to === "approved" ? "default" : "ghost"} disabled={pending} onClick={() => start(async () => {
      const r = await setQuestionStatus(weekId, [id], to);
      if (r.errors) toast.error(r.errors._form ?? "Couldn't change it.");
      else { toast.success(r.ok ?? "Done."); router.refresh(); }
    })}>
      {to === "approved" ? <><Check className="size-4" aria-hidden /> Approve</> : <><Undo2 className="size-4" aria-hidden /> Back to draft</>}
    </Button>
  );
}

export function DeleteQuestion({ id }: { id: string }) {
  return <ConfirmDelete action={deleteQuestion} id={id} label="Delete" title="Delete this question?" body="It's taken out of the bank. Quizzes already sent keep their results." variant="ghost" />;
}

export function QuestionImage({ id, hasImage }: { id: string; hasImage: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const upload = async (file: File) => {
    if (file.size > QUIZ_IMAGE_BYTES) return toast.error("Pictures can be up to 3 MB.");
    setBusy(true);
    try {
      const s = await startQuizImage(id, file.name, file.size);
      if (!s.ok) return toast.error(s.error);
      const { error } = await createClient().storage.from("lesson-resources").uploadToSignedUrl(s.path, s.token, file, { contentType: file.type || undefined });
      if (error) return toast.error("The upload didn't finish. Check the connection and try again.");
      const r = await finishQuizImage(id, s.path);
      if (r.errors) return toast.error(r.errors._form ?? "Couldn't save the picture.");
      toast.success(r.ok ?? "Picture added.");
      router.refresh();
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <>
      <input ref={input} type="file" accept=".jpg,.jpeg,.png,.webp" className="sr-only" aria-label="Picture for this question"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => input.current?.click()}>
        <ImagePlus className="size-4" aria-hidden /> {busy ? "Uploading…" : hasImage ? "Change picture" : "Add picture"}
      </Button>
      {hasImage && <ConfirmDelete action={removeQuizImage} id={id} label="Remove picture" title="Remove the picture?" body="The question stays." variant="ghost" />}
    </>
  );
}

/** Adds a question to a week, or edits one. */
export function QuestionForm({ weekId, question, onDone }: { weekId: string; question?: Question; onDone?: () => void }) {
  const ref = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const [state, action, pending] = useActionState(saveQuestion, {});
  const [kind, setKind] = useState<"mc" | "tf">(question?.kind ?? "mc");
  useActionFeedback(state, () => { if (!question) ref.current?.reset(); router.refresh(); onDone?.(); });
  const e = state.errors ?? {};
  const k = question?.id ?? `new-${weekId}`;
  const options = kind === "tf" ? [...TF_OPTIONS] : [0, 1, 2, 3].map((i) => (question?.kind === "mc" ? question.options[i] ?? "" : ""));
  return (
    <form ref={ref} action={action} className="space-y-3" noValidate>
      <FormError state={state} />
      {question ? <input type="hidden" name="id" value={question.id} /> : <input type="hidden" name="week_id" value={weekId} />}
      <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor={`kind-${k}`}>Type</Label>
          <select id={`kind-${k}`} name="kind" value={kind} onChange={(ev) => setKind(ev.target.value as "mc" | "tf")} className={selectClass}>
            <option value="mc">4 answers</option>
            <option value="tf">True or false</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`body-${k}`}>Question</Label>
          <textarea id={`body-${k}`} name="body" rows={2} defaultValue={question?.body ?? ""} className={inputClass} aria-invalid={!!e.body} />
          {e.body && <p className="text-sm text-red-700">{e.body}</p>}
        </div>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium text-ink">Answers <span className="font-normal text-muted-foreground">(tick the right one)</span></legend>
        {options.map((o, i) => (
          <div key={`${kind}-${i}`} className="flex items-center gap-2">
            <input type="radio" name="answer" value={i} defaultChecked={(question?.kind === kind ? question.answer : 0) === i}
              aria-label={`${kind === "tf" ? o : `Answer ${LETTERS[i]}`} is right`} className="size-4 accent-[var(--brand)]" />
            {kind === "tf" ? <span className="text-sm">{o}</span> : (
              <input name={`option${i}`} defaultValue={o} placeholder={`Answer ${LETTERS[i]}`} aria-label={`Answer ${LETTERS[i]}`} className={`${inputClass} h-9 py-1`} aria-invalid={!!e.options} />
            )}
          </div>
        ))}
        {(e.options || e.answer) && <p className="text-sm text-red-700">{e.options ?? e.answer}</p>}
      </fieldset>
      <div className="space-y-1.5">
        <Label htmlFor={`exp-${k}`}>Short explanation <span className="font-normal text-muted-foreground">(shown after they answer)</span></Label>
        <textarea id={`exp-${k}`} name="explanation" rows={2} defaultValue={question?.explanation ?? ""} className={inputClass} aria-invalid={!!e.explanation} />
        {e.explanation && <p className="text-sm text-red-700">{e.explanation}</p>}
      </div>
      {question?.status !== "approved" && (
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="approve" className="size-4" defaultChecked={!question} /> Approve it: it can go out in quizzes</label>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : question ? "Save question" : "Add question"}</Button>
        {onDone && <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>}
      </div>
    </form>
  );
}

export function EditQuestion({ weekId, question }: { weekId: string; question: Question }) {
  const [open, setOpen] = useState(false);
  if (!open) return <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}><Pencil className="size-4" aria-hidden /> Edit</Button>;
  return <div className="w-full rounded-lg border border-border p-3"><QuestionForm weekId={weekId} question={question} onDone={() => setOpen(false)} /></div>;
}
