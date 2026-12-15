"use client";

import { useActionState, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { MAX_CHILD_AGE, roomYears, type Room } from "@/lib/church";
import { saveRoom } from "./actions";

const AGES = Array.from({ length: MAX_CHILD_AGE + 1 }, (_, i) => i);

export function RoomDialog({ existing }: { existing?: Room }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<ActionState, FormData>(saveRoom, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  const years = existing ? roomYears(existing) : { from: 0, to: 2 };
  const key = existing?.id ?? "new";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {existing
          ? <Button variant="ghost" size="sm" aria-label={`Edit ${existing.name}`}><Pencil className="size-4" aria-hidden /> Edit</Button>
          : <Button><Plus className="size-4" aria-hidden /> New room</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{existing ? `Edit ${existing.name}` : "New room"}</DialogTitle>
            <DialogDescription>Children are placed by their age on the day.</DialogDescription>
          </DialogHeader>
          {existing && <input type="hidden" name="id" value={existing.id} />}
          <FormError state={state} />
          <Field id={`room-name-${key}`} name="name" label="Room name" placeholder="e.g. Toddlers" defaultValue={existing?.name} error={e.name} required />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <SelectField id={`room-from-${key}`} name="from" label="Youngest" defaultValue={years.from} error={e.from}>{AGES.map((a) => <option key={a} value={a}>{a === 0 ? "Newborn" : `Age ${a}`}</option>)}</SelectField>
            <SelectField id={`room-to-${key}`} name="to" label="Oldest" defaultValue={years.to} error={e.to}>{AGES.map((a) => <option key={a} value={a}>Age {a}</option>)}</SelectField>
            <Field id={`room-cap-${key}`} name="capacity" label="Most children" type="number" inputMode="numeric" min={1} max={1000} defaultValue={existing?.capacity ?? 20} error={e.capacity} required />
          </div>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save room"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
