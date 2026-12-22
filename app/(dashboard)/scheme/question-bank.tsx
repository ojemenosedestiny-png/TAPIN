import { Check, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Question } from "@/lib/quiz";
import { ApproveAll, DeleteQuestion, EditQuestion, GenerateQuestions, QuestionForm, QuestionImage, QuestionStatus } from "./quiz-forms";

const LETTERS = ["A", "B", "C", "D"];

/** A week's quiz questions: drafts to check and approve, and the approved ones quizzes are drawn from. */
export function QuestionBank({ weekId, questions, images, canEdit, aiReady }: {
  weekId: string; questions: Question[]; images: Map<string, string>; canEdit: boolean; aiReady: boolean;
}) {
  const drafts = questions.filter((q) => q.status === "draft");
  const approved = questions.length - drafts.length;
  return (
    <details className="rounded-lg border border-border" open={drafts.length > 0 && canEdit}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2.5">
        <span className="text-sm font-medium text-ink">Quiz questions</span>
        <span className="text-xs text-muted-foreground">
          {approved} approved{drafts.length ? ` · ${drafts.length} waiting for you to check` : ""}
          {approved > 0 && approved < 5 ? " · a quiz uses up to 5" : ""}
        </span>
      </summary>
      <div className="space-y-4 border-t border-border p-3">
        {approved === 0 && <p className="text-sm text-muted-foreground">No approved questions: a lesson on this week sends no quiz.</p>}
        {canEdit && (
          <div className="flex flex-wrap items-start gap-3">
            <GenerateQuestions weekId={weekId} ready={aiReady} />
            <ApproveAll weekId={weekId} ids={drafts.map((d) => d.id)} />
          </div>
        )}
        {questions.length > 0 && (
          <ol className="space-y-3">
            {questions.map((q, n) => (
              <li key={q.id} className={`rounded-lg border p-3 text-sm ${q.status === "draft" ? "border-amber-300 bg-amber-50/40" : "border-border"}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">{n + 1}.</span>
                  <Badge variant={q.status === "approved" ? "default" : "secondary"}>{q.status === "approved" ? "Approved" : "Draft"}</Badge>
                  {q.source === "ai" && <span className="flex items-center gap-1 text-xs text-muted-foreground"><Sparkles className="size-3" aria-hidden /> Drafted by Claude</span>}
                  <span className="text-xs text-muted-foreground">{q.kind === "tf" ? "True or false" : "4 answers"}</span>
                </div>
                <p className="mt-2 font-medium text-ink">{q.body}</p>
                {images.get(q.id) && (
                  // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link
                  <img src={images.get(q.id)} alt="" className="mt-2 max-h-40 rounded-md border border-border" />
                )}
                <ul className="mt-2 grid gap-1 sm:grid-cols-2">
                  {q.options.map((o, i) => (
                    <li key={i} className={`flex items-center gap-2 rounded-md px-2 py-1 ${i === q.answer ? "bg-emerald-50 font-medium text-emerald-900" : "text-ink"}`}>
                      <span className="w-4 text-xs text-muted-foreground">{q.kind === "mc" ? LETTERS[i] : ""}</span>
                      {o}{i === q.answer && <Check className="ml-auto size-4" aria-label="Right answer" />}
                    </li>
                  ))}
                </ul>
                {q.explanation && <p className="mt-2 text-xs text-muted-foreground">Why: {q.explanation}</p>}
                {canEdit && (
                  <div className="mt-3 flex flex-wrap items-center gap-1">
                    <QuestionStatus weekId={weekId} id={q.id} status={q.status} />
                    <EditQuestion weekId={weekId} question={q} />
                    <QuestionImage id={q.id} hasImage={!!q.image_path} />
                    <DeleteQuestion id={q.id} />
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
        {canEdit && (
          <details>
            <summary className="cursor-pointer text-sm font-medium text-brand">Write a question</summary>
            <div className="mt-3"><QuestionForm weekId={weekId} /></div>
          </details>
        )}
      </div>
    </details>
  );
}
