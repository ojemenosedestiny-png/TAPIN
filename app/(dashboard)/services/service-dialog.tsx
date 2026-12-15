"use client";

import { useActionState, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { WEEKDAYS } from "@/lib/church";
import { saveService } from "./actions";

export type ServiceRow = { id: string; name: string; weekday: number | null; on_date: string | null; checkin_opens_at: string; starts_at: string; ends_at: string; active: boolean };

export function ServiceDialog({ existing }: { existing?: ServiceRow }) {
  const [open, setOpen] = useState(false);
  const [repeat, setRepeat] = useState<"weekly" | "once">(existing?.on_date ? "once" : "weekly");
  const [state, action, pending] = useActionState<ActionState, FormData>(saveService, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  const key = existing?.id ?? "new";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {existing
          ? <Button variant="ghost" size="sm" aria-label={`Edit ${existing.name}`}><Pencil className="size-4" aria-hidden /> Edit</Button>
          : <Button><Plus className="size-4" aria-hidden /> New service</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{existing ? `Edit ${existing.name}` : "New service"}</DialogTitle>
            <DialogDescription>Check-in opens and closes by itself at these times. For a vigil, the end may be after midnight.</DialogDescription>
          </DialogHeader>
          {existing && <input type="hidden" name="id" value={existing.id} />}
          <FormError state={state} />
          <Field id={`sv-name-${key}`} name="name" label="Name" placeholder="e.g. First service" defaultValue={existing?.name} error={e.name} required />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <SelectField id={`sv-repeat-${key}`} name="repeat" label="How often" value={repeat} onChange={(ev) => setRepeat(ev.target.value === "once" ? "once" : "weekly")}>
              <option value="weekly">Every week</option>
              <option value="once">Once (special service or event)</option>
            </SelectField>
            {repeat === "weekly"
              ? <SelectField id={`sv-day-${key}`} name="weekday" label="Day" defaultValue={existing?.weekday ?? 7} error={e.weekday}>{WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</SelectField>
              : <Field id={`sv-date-${key}`} name="on_date" label="Date" type="date" defaultValue={existing?.on_date ?? ""} error={e.on_date} required />}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field id={`sv-opens-${key}`} name="checkin_opens_at" label="Check-in opens" type="time" defaultValue={existing?.checkin_opens_at.slice(0, 5) ?? "07:30"} error={e.checkin_opens_at} required />
            <Field id={`sv-starts-${key}`} name="starts_at" label="Starts" type="time" defaultValue={existing?.starts_at.slice(0, 5) ?? "08:00"} error={e.starts_at} required />
            <Field id={`sv-ends-${key}`} name="ends_at" label="Ends" type="time" defaultValue={existing?.ends_at.slice(0, 5) ?? "10:00"} error={e.ends_at} required />
          </div>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" name="active" defaultChecked={existing?.active ?? true} className="mt-0.5 size-4 accent-[var(--brand)]" />
            <span><span className="font-medium text-ink">In use.</span> <span className="text-muted-foreground">Untick to pause it, for example while the church is away.</span></span>
          </label>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save service"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
