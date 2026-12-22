"use client";

import { useActionState, useState } from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, SelectField, type ActionState } from "@/components/forms/field";
import { FilePicker } from "@/components/assignments/file-picker";
import { setAssignment, startTeacherUpload } from "../../../actions";

const textarea =
  "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive";

export function AssignmentForm({ classId, subjects, today, defaultDue }: { classId: string; subjects: { id: string; name: string }[]; today: string; defaultDue: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setAssignment, {});
  const [uploading, setUploading] = useState(false);
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-4">
      <FormError state={state} />
      <input type="hidden" name="class_id" value={classId} />
      <SelectField name="subject_id" label="Subject" error={e.subject_id} defaultValue={subjects.length === 1 ? subjects[0]!.id : ""} required>
        {subjects.length > 1 && <option value="" disabled>Choose a subject</option>}
        {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </SelectField>
      <Field name="title" label="Title" maxLength={120} required error={e.title} placeholder="Fractions: exercise 4B" />
      <div className="space-y-1.5">
        <Label htmlFor="instructions">Instructions</Label>
        <textarea id="instructions" name="instructions" rows={6} maxLength={4000} className={textarea} aria-invalid={!!e.instructions}
          placeholder="Answer questions 1 to 10 on page 42. Show your working." />
        {e.instructions && <p className="text-sm text-red-700">{e.instructions}</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field name="due_date" label="Due date" type="date" min={today} defaultValue={defaultDue} required error={e.due_date} />
        <Field name="due_time" label="Due time" type="time" defaultValue="08:00" required error={e.due_time} />
        <Field name="max_mark" label="Marked out of" type="number" min={1} max={1000} inputMode="numeric" error={e.max_mark} hint="Leave empty for comments only." />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-ink">Files for the class <span className="font-normal text-muted-foreground">(optional)</span></p>
        <FilePicker start={startTeacherUpload} label="Attach a worksheet" onBusy={setUploading} />
      </div>
      <Button type="submit" disabled={pending || uploading}><Send className="size-4" aria-hidden /> {pending ? "Setting…" : uploading ? "Waiting for the upload…" : "Set assignment"}</Button>
    </form>
  );
}
