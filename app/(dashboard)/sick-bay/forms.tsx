"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormError, SelectField, useActionFeedback } from "@/components/forms/field";
import { addVisit, closeVisit, saveVisitNote } from "./actions";

export type OpenVisit = { id: string; child: string; className: string | null; came: string; from: string; note: string | null };

const area = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** A child in the sick bay now: the nurse's note, then back to class or going home. */
export function VisitCard({ visit }: { visit: OpenVisit }) {
  const [note, setNote] = useState(visit.note ?? "");
  const [state, act, pending] = useActionState(closeVisit, {});
  useActionFeedback(state);
  return (
    <article className="surface rounded-xl p-5 shadow-sm" aria-labelledby={`v-${visit.id}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`v-${visit.id}`} className="font-semibold text-ink">{visit.child}{visit.className && <span className="font-normal text-muted-foreground"> · {visit.className}</span>}</h3>
        <p className="text-xs tabular-nums text-muted-foreground">Came at {visit.came} · {visit.from}</p>
      </header>
      <form action={act} className="mt-3 space-y-3">
        <input type="hidden" name="id" value={visit.id} />
        <div className="space-y-1.5">
          <Label htmlFor={`note-${visit.id}`}>Note (optional)</Label>
          <textarea id={`note-${visit.id}`} name="note" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Headache, rested 20 minutes" className={area} />
          <p className="text-xs text-muted-foreground">Where the school shares the day timeline, parents see this note in their child&apos;s day. Keep it short and kind.</p>
        </div>
        <FormError state={state} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" name="outcome" value="back_to_class" disabled={pending}>Back to class</Button>
          <Button type="submit" name="outcome" value="home" variant="outline" disabled={pending}>Going home</Button>
          <Button type="submit" name="outcome" value="other" variant="ghost" disabled={pending}>Other</Button>
        </div>
      </form>
    </article>
  );
}

/** Edit the note on a visit that has ended. */
export function NoteForm({ id, note }: { id: string; note: string | null }) {
  const [state, act, pending] = useActionState(saveVisitNote, {});
  useActionFeedback(state);
  return (
    <form action={act} className="flex flex-wrap items-start gap-2">
      <input type="hidden" name="id" value={id} />
      <label className="sr-only" htmlFor={`n-${id}`}>Note</label>
      <input id={`n-${id}`} name="note" defaultValue={note ?? ""} maxLength={300} placeholder="Add a note" className="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-3 text-sm" />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>Save</Button>
    </form>
  );
}

/** A child who came without tapping out (at break, or brought in). */
export function AddVisit({ students }: { students: { id: string; label: string }[] }) {
  const [state, act, pending] = useActionState(addVisit, {});
  useActionFeedback(state);
  return (
    <form action={act} className="flex flex-wrap items-end gap-3">
      <div className="min-w-64 flex-1">
        <SelectField name="student_id" label="Child" defaultValue="" error={state.errors?.student_id}>
          <option value="" disabled>Choose a child</option>
          {students.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </SelectField>
      </div>
      <Button type="submit" disabled={pending}>Add to sick bay</Button>
    </form>
  );
}
