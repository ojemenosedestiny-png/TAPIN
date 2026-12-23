"use client";

import { useActionState, useState } from "react";
import { CalendarClock, Check, Copy, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Field, FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { acceptAction, declineAction, saveSettingsAction, scheduleAction, waiveAction } from "./actions";

const textarea = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

function useDialogAction(action: (prev: ActionState, fd: FormData) => Promise<ActionState>) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(action, {});
  useActionFeedback(state, () => setOpen(false));
  return { open, setOpen, state, run, pending, e: state.errors ?? {} };
}

function Note({ name = "note", label, hint, rows = 2, error }: { name?: string; label: string; hint?: string; rows?: number; error?: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <textarea id={name} name={name} rows={rows} maxLength={300} className={textarea} aria-describedby={hint ? `${name}-hint` : undefined} />
      {hint && !error && <p id={`${name}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

export function CopyLink({ url }: { url: string }) {
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(url).then(() => toast.success("Link copied."), () => toast.error("Couldn't copy. Select the link and copy it."))}>
      <Copy className="size-4" aria-hidden /> Copy link
    </Button>
  );
}

// ------------------------------------------------------------------ settings

type Settings = { open: boolean; feeNaira: string; intro: string; classIds: string[]; documents: string[]; prefix: string; next: number };

export function SettingsForm({ s, classes }: { s: Settings; classes: { id: string; name: string }[] }) {
  const [state, run, pending] = useActionState(saveSettingsAction, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const [prefix, setPrefix] = useState(s.prefix);
  const [next, setNext] = useState(String(s.next));
  const sample = `${prefix.trim()}${String(Math.max(1, Number(next) || 1)).padStart(4, "0")}`;
  const chosen = new Set(s.classIds);

  return (
    <form action={run} className="space-y-8">
      <FormError state={state} />
      <section className="space-y-4">
        <label className="flex items-start gap-3 rounded-xl border border-border p-4 text-sm has-checked:border-brand/40 has-checked:bg-brand/5">
          <input type="checkbox" name="open" defaultChecked={s.open} className="mt-0.5 size-4 accent-brand" />
          <span><span className="font-medium text-ink">Take applications online</span>
            <span className="block text-muted-foreground">Families can apply on your TapIn address, and the front page shows &quot;Apply for admission&quot;.</span></span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="form_fee" label="Form fee (₦)" inputMode="decimal" defaultValue={s.feeNaira} error={e.form_fee} hint="0 for free. Paid with OPay into the school fees wallet." />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="intro">Words at the top of the form (optional)</Label>
          <textarea id="intro" name="intro" rows={3} maxLength={600} defaultValue={s.intro} className={textarea} placeholder="Admissions for the new session are open for Nursery 1 to JSS 1." />
          {e.intro && <p className="text-sm text-red-700">{e.intro}</p>}
        </div>
      </section>

      <fieldset className="space-y-3">
        <legend className="font-medium text-ink">Classes taking applications</legend>
        {classes.length === 0 ? <p className="text-sm text-muted-foreground">Add your classes on the Classes page first.</p> : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {classes.map((c) => (
              <label key={c.id} className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border px-3 py-2.5 text-sm has-checked:border-brand/40 has-checked:bg-brand/5">
                <input type="checkbox" name="class_ids" value={c.id} defaultChecked={chosen.has(c.id)} className="size-4 shrink-0 accent-brand" />
                <span className="truncate text-ink">{c.name}</span>
              </label>
            ))}
          </div>
        )}
        {e.class_ids && <p className="text-sm text-red-700">{e.class_ids}</p>}
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor="documents">Documents to ask for</Label>
        <textarea id="documents" name="documents" rows={4} defaultValue={s.documents.join("\n")} className={textarea} aria-describedby="documents-hint" />
        <p id="documents-hint" className="text-xs text-muted-foreground">One per line, up to 8. Families upload a photo or PDF of each.</p>
        {e.documents && <p className="text-sm text-red-700">{e.documents}</p>}
      </div>

      <fieldset className="space-y-3">
        <legend className="font-medium text-ink">Admission numbers</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="number_prefix" label="Starts with" placeholder="NWE/2027/" value={prefix} onChange={(ev) => setPrefix(ev.currentTarget.value)} maxLength={20} error={e.number_prefix} />
          <Field name="next_number" label="Next number" inputMode="numeric" value={next} onChange={(ev) => setNext(ev.currentTarget.value)} error={e.next_number} />
        </div>
        <p className="text-sm text-muted-foreground">The next child accepted gets <span className="font-medium tabular-nums text-ink">{sample}</span>. You can still type a different number when accepting.</p>
      </fieldset>

      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save settings"}</Button>
    </form>
  );
}

// ------------------------------------------------------------------ one application

export function WaiveButton({ id, feeText }: { id: string; feeText: string }) {
  const d = useDialogAction(waiveAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button variant="outline">Waive form fee</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Waive the {feeText} form fee?</DialogTitle>
            <DialogDescription>The application moves to New without payment, and the parent gets the &quot;we have your application&quot; message.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={d.state} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => d.setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={d.pending}>{d.pending ? "Waiving…" : "Waive fee"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ScheduleDialog({ id, child, current }: { id: string; child: string; current?: { kind: string; date: string; time: string; place: string; note: string } }) {
  const d = useDialogAction(scheduleAction);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        <Button variant={current ? "outline" : "default"}><CalendarClock className="size-4" aria-hidden /> {current ? "Change date" : "Book test or interview"}</Button>
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{current ? "Change the date" : "Book a test or interview"}</DialogTitle>
            <DialogDescription>{child}&apos;s parent gets the date, time and place on WhatsApp.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={d.state} />
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">What</legend>
            <div className="grid grid-cols-2 gap-2">
              {[["test", "Entrance test"], ["interview", "Interview"]].map(([v, l]) => (
                <label key={v} className="flex h-10 cursor-pointer items-center justify-center rounded-lg border border-input text-sm has-checked:border-brand has-checked:bg-brand/10 has-checked:font-medium has-checked:text-brand">
                  <input type="radio" name="kind" value={v} defaultChecked={(current?.kind ?? "test") === v} className="sr-only" />{l}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <Field name="date" label="Date" type="date" min={today} defaultValue={current?.date} error={d.e.date} required />
            <Field name="time" label="Time" type="time" defaultValue={current?.time ?? "09:00"} error={d.e.time} required />
          </div>
          <Field name="place" label="Where" placeholder="School hall, main building" defaultValue={current?.place} maxLength={120} error={d.e.place} required />
          <Note label="Anything to bring (optional)" hint="For example: pencil, eraser and the last report card." error={d.e.note} />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Booking…" : current ? "Save and tell the parent" : "Book and tell the parent"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type AcceptOptions = { classes: { id: string; name: string }[]; terms: { id: string; name: string }[]; nextNumber: string };

export function AcceptDialog({ id, child, classId, options }: { id: string; child: string; classId: string | null; options: AcceptOptions }) {
  const d = useDialogAction(acceptAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button className="bg-emerald-700 text-white hover:bg-emerald-800"><Check className="size-4" aria-hidden /> Accept</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Accept {child}</DialogTitle>
            <DialogDescription>This adds {child.split(" ")[0]} to Students, links the parent by their WhatsApp number, and sends the offer.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={d.state} />
          <SelectField name="class_id" label="Class" defaultValue={classId ?? ""} error={d.e.class_id} required>
            <option value="" disabled>Choose a class</option>
            {options.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
          <Field name="admission_no" label="Admission number" placeholder={options.nextNumber} maxLength={40} error={d.e.admission_no}
            hint={`Leave empty for the next one: ${options.nextNumber}.`} />
          <SelectField name="term_id" label="First bill" defaultValue={options.terms[0]?.id ?? ""} error={d.e.term_id}>
            <option value="">No bill now</option>
            {options.terms.map((t) => <option key={t.id} value={t.id}>{t.name} fees</option>)}
          </SelectField>
          <Note label="Note to the parent (optional)" hint="For example: resumption date, uniform pick-up." error={d.e.note} />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Accepting…" : "Accept and send the offer"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeclineDialog({ id, child }: { id: string; child: string }) {
  const d = useDialogAction(declineAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button variant="outline" className="text-red-700 hover:text-red-800"><X className="size-4" aria-hidden /> Decline</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Decline {child}?</DialogTitle>
            <DialogDescription>The parent gets a polite message on WhatsApp. This can&apos;t be undone; they can apply again.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={d.state} />
          <Note label="Note to the parent (optional)" hint="Added to the message. Keep it kind." error={d.e.note} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => d.setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={d.pending}>{d.pending ? "Declining…" : "Decline"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
