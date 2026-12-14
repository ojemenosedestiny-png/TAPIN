"use client";

import { useActionState, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { INCIDENT_LABEL, INCIDENT_TYPES, ROLE_LABEL, INCIDENT_ROLES } from "@/lib/safety";
import { cn } from "@/lib/utils";
import { submitIncident } from "./actions";

type Kid = { id: string; label: string; className: string };
const area = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";
const select = "h-9 w-full rounded-md border border-input bg-card px-3 text-sm";

/** A few taps: who (each as affected, involved or witness), what, where, when, and a short note. */
export function IncidentForm({ kids }: { kids: Kid[] }) {
  const ref = useRef<HTMLFormElement>(null);
  const [rows, setRows] = useState(2);
  const [type, setType] = useState("");
  const [state, act, pending] = useActionState(submitIncident, {});
  useActionFeedback(state, () => { ref.current?.reset(); setType(""); setRows(2); });
  const e = state.errors ?? {};
  const classes = [...new Set(kids.map((k) => k.className))];
  return (
    <form ref={ref} action={act} className="space-y-6" noValidate>
      <input type="hidden" name="tz_offset" value={-60} /> {/* Nigeria: UTC+1 all year */}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">Children</legend>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <select name={`child_${i + 1}`} defaultValue="" aria-label={`Child ${i + 1}`} className={select}>
              <option value="">Choose a child</option>
              {classes.map((c) => (
                <optgroup key={c} label={c}>
                  {kids.filter((k) => k.className === c).map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
                </optgroup>
              ))}
            </select>
            <select name={`role_${i + 1}`} defaultValue={i === 0 ? "affected" : "involved"} aria-label={`Child ${i + 1}'s part`} className={select}>
              {INCIDENT_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          </div>
        ))}
        {e.child_1 && <p className="text-sm text-red-700">{e.child_1}</p>}
        {rows < 8 && <Button type="button" variant="outline" size="sm" onClick={() => setRows((r) => r + 1)}>Add another child</Button>}
        <p className="text-xs text-muted-foreground">Affected: it happened to them. Involved: they took part. Witness: they saw it.</p>
      </fieldset>

      <fieldset>
        <legend className="text-sm font-medium text-ink">What happened</legend>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {INCIDENT_TYPES.map((t) => (
            <label key={t} className={cn("cursor-pointer rounded-lg border px-3 py-2.5 text-sm", type === t ? "border-brand bg-accent" : "border-border")}>
              <input type="radio" name="type" value={t} checked={type === t} onChange={() => setType(t)} className="sr-only" />
              {INCIDENT_LABEL[t]}
            </label>
          ))}
        </div>
        {e.type && <p className="mt-1 text-sm text-red-700">{e.type}</p>}
      </fieldset>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field name="place" label="Where" placeholder="Playground" error={e.place} />
        <Field name="happened_at" label="When" type="datetime-local" error={e.happened_at} hint="Leave blank for just now" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="note">Short note (optional)</Label>
        <textarea id="note" name="note" rows={3} maxLength={1000} className={area} />
        {e.note && <p className="text-sm text-red-700">{e.note}</p>}
      </div>
      <FormError state={state} />
      <Button type="submit" disabled={pending}>{pending ? "Sending…" : "Send to the safety leads"}</Button>
    </form>
  );
}
