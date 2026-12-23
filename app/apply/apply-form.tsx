"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, SelectField, type ActionState } from "@/components/forms/field";
import { cn } from "@/lib/utils";
import { submitApplication } from "./actions";

const STEPS = ["Your child", "You", "Check and send"] as const;
const STEP_OF: Record<string, number> = {
  class_id: 0, child_first: 0, child_last: 0, child_other: 0, date_of_birth: 0, gender: 0, previous_school: 0, health_note: 0,
  parent_name: 1, parent_phone: 1, parent_email: 1, relationship: 1, address: 1, consent: 2,
};
const textarea = "w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm dark:bg-input/30";

type Summary = { label: string; value: string }[];

/** The application, in three short steps. Nothing is saved until the last one. */
export function ApplyForm({ classes, documents, feeText }: { classes: { id: string; name: string }[]; documents: string[]; feeText: string | null }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(submitApplication, {});
  const [step, setStep] = useState(0);
  const [summary, setSummary] = useState<Summary>([]);
  const form = useRef<HTMLFormElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const e = state.errors ?? {};

  // A problem found on the server: go back to the step it's on.
  useEffect(() => {
    const first = Object.keys(state.errors ?? {}).find((k) => k in STEP_OF);
    if (first) startTransition(() => setStep(STEP_OF[first]));
  }, [state]);

  const section = (i: number) => form.current?.querySelector<HTMLElement>(`[data-step="${i}"]`);
  const go = (to: number) => {
    if (to > step) {
      const fields = section(step)?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea") ?? [];
      for (const f of fields) if (!f.reportValidity()) return;
    }
    if (to === 2 && form.current) {
      const d = new FormData(form.current);
      const v = (k: string) => String(d.get(k) ?? "").trim();
      const cls = classes.find((c) => c.id === v("class_id"))?.name ?? "";
      setSummary([
        { label: "Child", value: [v("child_first"), v("child_other"), v("child_last")].filter(Boolean).join(" ") },
        { label: "Class", value: cls },
        { label: "Date of birth", value: v("date_of_birth") ? new Date(`${v("date_of_birth")}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "" },
        { label: "Parent", value: [v("parent_name"), v("relationship") && `(${v("relationship")})`].filter(Boolean).join(" ") },
        { label: "WhatsApp number", value: v("parent_phone") },
      ]);
    }
    setStep(to);
    top.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <form
      ref={form} noValidate
      onSubmit={(ev) => { ev.preventDefault(); const d = new FormData(ev.currentTarget); startTransition(() => action(d)); }}
      className="surface overflow-hidden rounded-2xl"
    >
      <div ref={top} className="scroll-mt-4 border-b border-border px-5 py-4 sm:px-8">
        <ol className="flex items-center gap-2 text-sm">
          {STEPS.map((s, i) => (
            <li key={s} className={cn("flex min-w-0 items-center gap-2", i < STEPS.length - 1 && "flex-1")}>
              <span aria-hidden className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                i < step ? "bg-brand text-white" : i === step ? "bg-brand/15 text-brand ring-1 ring-brand" : "bg-muted text-muted-foreground",
              )}>{i < step ? <Check className="size-3.5" /> : i + 1}</span>
              <span className={cn("truncate", i === step ? "font-medium text-ink" : "hidden text-muted-foreground sm:inline")} aria-current={i === step ? "step" : undefined}>{s}</span>
              {i < STEPS.length - 1 && <span aria-hidden className="h-px flex-1 bg-border" />}
            </li>
          ))}
        </ol>
      </div>

      <div className="space-y-5 px-5 py-6 sm:px-8 sm:py-8">
        <FormError state={state} />
        {/* Robots fill this; people never see it. */}
        <div aria-hidden className="absolute left-[-10000px] top-auto size-px overflow-hidden">
          <label htmlFor="website">Website</label><input id="website" name="website" tabIndex={-1} autoComplete="off" />
        </div>

        <fieldset data-step="0" className={cn("space-y-5", step !== 0 && "hidden")}>
          <legend className="sr-only">Your child</legend>
          <SelectField name="class_id" label="Class you're applying for" error={e.class_id} required defaultValue="" className="[&_select]:h-11 md:[&_select]:h-10">
            <option value="" disabled>Choose a class</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field name="child_first" label="First name" autoComplete="off" required maxLength={60} error={e.child_first} className="[&_input]:h-11 md:[&_input]:h-10" />
            <Field name="child_last" label="Surname" autoComplete="off" required maxLength={60} error={e.child_last} className="[&_input]:h-11 md:[&_input]:h-10" />
          </div>
          <Field name="child_other" label="Other names (optional)" autoComplete="off" maxLength={60} error={e.child_other} className="[&_input]:h-11 md:[&_input]:h-10" />
          <div className="grid gap-5 sm:grid-cols-2">
            <Field name="date_of_birth" label="Date of birth" type="date" required min="1990-01-01" error={e.date_of_birth} className="[&_input]:h-11 md:[&_input]:h-10" />
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium leading-none">Boy or girl</legend>
              <div className="grid grid-cols-2 gap-2 pt-1.5">
                {[["male", "Boy"], ["female", "Girl"]].map(([v, l]) => (
                  <label key={v} className="flex h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border border-input text-sm has-checked:border-brand has-checked:bg-brand/10 has-checked:font-medium has-checked:text-brand md:h-10">
                    <input type="radio" name="gender" value={v} required className="sr-only" />{l}
                  </label>
                ))}
              </div>
              {e.gender && <p className="text-sm text-red-700">{e.gender}</p>}
            </fieldset>
          </div>
          <Field name="previous_school" label="Present or last school (optional)" maxLength={120} error={e.previous_school} className="[&_input]:h-11 md:[&_input]:h-10" />
          <div className="space-y-1.5">
            <Label htmlFor="health_note">Allergies or health needs the school should know (optional)</Label>
            <textarea id="health_note" name="health_note" rows={3} maxLength={500} className={textarea} aria-invalid={!!e.health_note} />
            {e.health_note && <p className="text-sm text-red-700">{e.health_note}</p>}
          </div>
        </fieldset>

        <fieldset data-step="1" className={cn("space-y-5", step !== 1 && "hidden")}>
          <legend className="sr-only">You</legend>
          <Field name="parent_name" label="Your full name" autoComplete="name" required maxLength={120} error={e.parent_name} className="[&_input]:h-11 md:[&_input]:h-10" />
          <div className="grid gap-5 sm:grid-cols-2">
            <Field name="parent_phone" label="WhatsApp number" type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" required error={e.parent_phone}
              hint="The school replies here." className="[&_input]:h-11 md:[&_input]:h-10" />
            <SelectField name="relationship" label="You are the child's" defaultValue="" error={e.relationship} className="[&_select]:h-11 md:[&_select]:h-10">
              <option value="">Choose</option>
              {["Mother", "Father", "Guardian", "Grandparent", "Other relative"].map((r) => <option key={r}>{r}</option>)}
            </SelectField>
          </div>
          <Field name="parent_email" label="Email (optional)" type="email" autoComplete="email" maxLength={254} error={e.parent_email} className="[&_input]:h-11 md:[&_input]:h-10" />
          <div className="space-y-1.5">
            <Label htmlFor="address">Home address (optional)</Label>
            <textarea id="address" name="address" rows={2} maxLength={300} autoComplete="street-address" className={textarea} aria-invalid={!!e.address} />
            {e.address && <p className="text-sm text-red-700">{e.address}</p>}
          </div>
        </fieldset>

        <div data-step="2" className={cn("space-y-5", step !== 2 && "hidden")}>
          <dl className="divide-y divide-border rounded-xl border border-border">
            {summary.map((s) => (
              <div key={s.label} className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:gap-4">
                <dt className="text-sm text-muted-foreground sm:w-36 sm:shrink-0">{s.label}</dt>
                <dd className="min-w-0 break-words text-sm font-medium text-ink">{s.value || "—"}</dd>
              </div>
            ))}
          </dl>
          <div className="rounded-xl bg-muted/60 px-4 py-3 text-sm text-ink">
            <p className="font-medium">What happens next</p>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-muted-foreground">
              {feeText && <li>Pay the form fee of <span className="font-medium text-ink">{feeText}</span> with OPay (card, transfer or USSD).</li>}
              {documents.length > 0 && <li>Upload photos or PDFs of: {documents.join(", ")}.</li>}
              <li>The school replies on WhatsApp with a date for the entrance test or interview.</li>
            </ul>
          </div>
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <input type="checkbox" name="consent" className="mt-0.5 size-4 shrink-0 accent-brand" aria-invalid={!!e.consent} />
            <span className="text-ink">The details are true, and the school may use them to consider this application and contact me about it.</span>
          </label>
          {e.consent && <p className="-mt-3 text-sm text-red-700">{e.consent}</p>}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-border px-5 py-4 sm:px-8">
        {step > 0
          ? <Button type="button" variant="ghost" className="h-11 md:h-10" onClick={() => go(step - 1)}><ArrowLeft className="size-4" /> Back</Button>
          : <span />}
        {/* Separate keys: a click on Next must never land on Send as it appears. */}
        {step < 2
          ? <Button key="next" type="button" className="motion-press h-11 px-5 md:h-10" onClick={() => go(step + 1)}>Next <ArrowRight className="size-4" /></Button>
          : <Button key="send" type="submit" className="motion-press h-11 px-5 md:h-10" disabled={pending}>{pending ? "Sending…" : feeText ? "Send and pay the form fee" : "Send application"}</Button>}
      </div>
    </form>
  );
}
