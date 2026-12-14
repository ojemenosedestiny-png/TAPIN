"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { cn } from "@/lib/utils";
import { closeHelp } from "../../actions";

const area = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** The record: what happened, what was done, and whether the parents were told (who, and why). */
export function CloseHelpForm({ id }: { id: string }) {
  const [state, act, pending] = useActionState(closeHelp, {});
  useActionFeedback(state);
  const [told, setTold] = useState<"yes" | "no" | "">("");
  const e = state.errors ?? {};
  return (
    <form action={act} className="surface mt-6 space-y-5 rounded-xl p-6 shadow-sm" noValidate>
      <h2 className="font-semibold text-ink">After you&apos;ve talked to the child</h2>
      <input type="hidden" name="id" value={id} />
      <div className="space-y-1.5">
        <Label htmlFor="outcome">What happened and what was done</Label>
        <textarea id="outcome" name="outcome" rows={5} maxLength={1000} className={area} aria-invalid={!!e.outcome} />
        {e.outcome && <p className="text-sm text-red-700">{e.outcome}</p>}
      </div>
      <fieldset>
        <legend className="text-sm font-medium text-ink">Were the parents told?</legend>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:max-w-sm">
          {(["yes", "no"] as const).map((v) => (
            <label key={v} className={cn("cursor-pointer rounded-lg border px-4 py-2.5 text-sm", told === v ? "border-brand bg-accent" : "border-border")}>
              <input type="radio" name="parent_told" value={v} checked={told === v} onChange={() => setTold(v)} className="sr-only" />
              {v === "yes" ? "Yes" : "No"}
            </label>
          ))}
        </div>
        {e.parent_told && <p className="mt-1 text-sm text-red-700">{e.parent_told}</p>}
      </fieldset>
      {told === "yes" && <Field name="parent_told_by" label="Who told them" error={e.parent_told_by} />}
      <div className="space-y-1.5">
        <Label htmlFor="reason">Why (the reason for this decision)</Label>
        <textarea id="reason" name="reason" rows={3} maxLength={500} className={area} aria-invalid={!!e.reason} />
        {e.reason && <p className="text-sm text-red-700">{e.reason}</p>}
      </div>
      <FormError state={state} />
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Close and record"}</Button>
      <p className="text-xs text-muted-foreground">This record can&apos;t be edited or deleted later.</p>
    </form>
  );
}
