"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, SelectField, useActionFeedback } from "@/components/forms/field";
import { saveMomentsSettings } from "./moments-actions";

export function MomentsSettingsForm({ values }: { values: { perClassPerDay: number; who: string; keepDays: number } }) {
  const [state, act, pending] = useActionState(saveMomentsSettings, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <form action={act} className="space-y-4" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field name="per_class_per_day" label="Moments per class per day" type="number" min={1} max={10} inputMode="numeric" defaultValue={values.perClassPerDay} error={e.per_class_per_day} />
        <SelectField name="who" label="Who can take them" defaultValue={values.who} error={e.who}>
          <option value="teachers">Teachers only</option>
          <option value="teachers_and_admins">Teachers and school admins</option>
        </SelectField>
        <Field name="keep_days" label="Delete photos after (days)" type="number" min={1} max={90} inputMode="numeric" defaultValue={values.keepDays} error={e.keep_days} />
      </div>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save Moments settings"}</Button>
    </form>
  );
}
