"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormError, useActionFeedback, type ActionState } from "@/components/forms/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { markWork } from "../../actions";

export function MarkForm({ assignmentId, submissionId, maxMark, mark, feedback, marked }: {
  assignmentId: string; submissionId: string; maxMark: number | null; mark: number | null; feedback: string | null; marked: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(!marked);
  const [state, action, pending] = useActionState<ActionState, FormData>(markWork, {});
  useActionFeedback(state, () => { setEditing(false); router.refresh(); });
  const e = state.errors ?? {};
  if (!editing) {
    return (
      <div className="flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
        <p className="text-sm text-ink">{feedback ? <span className="whitespace-pre-line">{feedback}</span> : <span className="text-muted-foreground">No comment.</span>}</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(true)}><Pencil className="size-4" aria-hidden /> Change</Button>
      </div>
    );
  }
  const id = `m-${submissionId}`;
  return (
    <form action={action} className="space-y-3 rounded-lg border border-border p-3">
      <FormError state={state} />
      <input type="hidden" name="assignment_id" value={assignmentId} />
      <input type="hidden" name="submission_id" value={submissionId} />
      <div className="flex flex-col gap-3 sm:flex-row">
        {maxMark != null && (
          <div className="space-y-1.5 sm:w-32">
            <Label htmlFor={`${id}-mark`}>Mark <span className="font-normal text-muted-foreground">/ {maxMark}</span></Label>
            <Input id={`${id}-mark`} name="mark" type="number" step="0.5" min={0} max={maxMark} inputMode="decimal" defaultValue={mark ?? ""} aria-invalid={!!e.mark} />
          </div>
        )}
        <div className="flex-1 space-y-1.5">
          <Label htmlFor={`${id}-fb`}>Comment for the student</Label>
          <Input id={`${id}-fb`} name="feedback" maxLength={1000} defaultValue={feedback ?? ""} placeholder="Optional" aria-invalid={!!e.feedback} />
        </div>
      </div>
      {(e.mark || e.feedback) && <p className="text-sm text-red-700">{e.mark ?? e.feedback}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}><Check className="size-4" aria-hidden /> {pending ? "Saving…" : marked ? "Save mark" : "Mark"}</Button>
        {marked && <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>}
      </div>
    </form>
  );
}
