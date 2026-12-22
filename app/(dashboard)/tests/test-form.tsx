"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { createTestAction, updateTestAction } from "./actions";

const textarea = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

export type TestFormValues = {
  title: string; instructions: string; minutes: number; open_date: string; open_time: string; close_date: string; close_time: string;
  question_count: string; show_answers: boolean; counts_toward: string;
};

export function TestForm({ classes, parts, initial, testId, fixedLabel, today }: {
  classes: { id: string; name: string; subjects: { id: string; name: string }[] }[];
  parts: { key: string; name: string; max: number }[] | null; initial: TestFormValues; testId?: string; fixedLabel?: string; today: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(testId ? updateTestAction : createTestAction, {});
  useActionFeedback(state);
  const [classId, setClassId] = useState(classes.length === 1 ? classes[0].id : "");
  const subjects = classes.find((c) => c.id === classId)?.subjects ?? [];
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-4">
      <FormError state={state} />
      {testId && <input type="hidden" name="test_id" value={testId} />}
      {testId ? <p className="text-sm text-muted-foreground">{fixedLabel}</p> : (
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField name="class_id" label="Class" value={classId} onChange={(ev) => setClassId(ev.target.value)} error={e.class_id} required>
            <option value="" disabled>Choose a class</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
          <SelectField key={classId} name="subject_id" label="Subject" defaultValue={subjects.length === 1 ? subjects[0].id : ""} error={e.subject_id} required disabled={!classId}>
            <option value="" disabled>{classId ? "Choose a subject" : "Choose the class first"}</option>
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        </div>
      )}
      <Field name="title" label="Title" maxLength={120} required defaultValue={initial.title} error={e.title} placeholder="First term CA 1: Mathematics" />
      <div className="space-y-1.5">
        <Label htmlFor="instructions">Instructions <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <textarea id="instructions" name="instructions" rows={3} maxLength={2000} className={textarea} defaultValue={initial.instructions} placeholder="Answer every question. You can change an answer until you press Finish." />
        {e.instructions && <p className="text-sm text-red-700">{e.instructions}</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="minutes" label="Time allowed (minutes)" type="number" min={5} max={240} inputMode="numeric" required defaultValue={initial.minutes} error={e.minutes} />
        <Field name="question_count" label="Questions each student gets" type="number" min={1} max={200} inputMode="numeric" defaultValue={initial.question_count} error={e.question_count}
          hint="Leave empty for every question. Fewer: each student gets a random pick." />
      </div>
      <div className="grid gap-4 sm:grid-cols-4">
        <Field name="open_date" label="Opens" type="date" min={testId ? undefined : today} required defaultValue={initial.open_date} error={e.open_date} />
        <Field name="open_time" label="at" type="time" required defaultValue={initial.open_time} error={e.open_time} />
        <Field name="close_date" label="Closes" type="date" min={today} required defaultValue={initial.close_date} error={e.close_date} />
        <Field name="close_time" label="at" type="time" required defaultValue={initial.close_time} error={e.close_time} />
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">A student who starts late still gets the full time, but never past the closing time.</p>
      {parts && (
        <SelectField name="counts_toward" label="Counts toward results" defaultValue={initial.counts_toward} error={e.counts_toward}>
          <option value="">Doesn&apos;t count</option>
          {parts.map((p) => <option key={p.key} value={p.key}>{p.name} (out of {p.max})</option>)}
        </SelectField>
      )}
      <label className="flex items-start gap-3">
        <input type="checkbox" name="show_answers" className="mt-1 size-4" defaultChecked={initial.show_answers} />
        <span>
          <span className="block text-sm font-medium text-ink">Show students the right answers after it closes</span>
          <span className="block text-sm text-muted-foreground">They always see their score once they finish.</span>
        </span>
      </label>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : testId ? "Save changes" : "Create test"}</Button>
    </form>
  );
}
