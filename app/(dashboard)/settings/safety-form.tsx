"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, SelectField, useActionFeedback } from "@/components/forms/field";
import { saveSafetyPeople } from "./safety-actions";

const MAX_LEADS = 5;
export type SafetyFormValues = {
  logins: { id: string; name: string; role: string }[];
  principal: { userId: string; phone: string } | null;
  leads: { userId: string; phone: string }[];
  openWithin: number;
};

/** The principal and the safety leads (in escalation order), with WhatsApp numbers. */
export function SafetyPeopleForm({ values }: { values: SafetyFormValues }) {
  const [state, act, pending] = useActionState(saveSafetyPeople, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const options = (
    <>
      <option value="">Nobody</option>
      {values.logins.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </>
  );
  return (
    <form action={act} className="space-y-5" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField name="principal_user" label="Principal" defaultValue={values.principal?.userId ?? ""} error={e.principal_user}>{options}</SelectField>
        <Field name="principal_phone" label="Principal's WhatsApp" type="tel" inputMode="tel" defaultValue={values.principal?.phone ?? ""} error={e.principal_phone} />
      </div>
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-ink">Safety leads (at least two, in the order they should be called)</legend>
        {Array.from({ length: MAX_LEADS }, (_, i) => (
          <div key={i} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SelectField name={`lead_user_${i + 1}`} label={`Lead ${i + 1}`} defaultValue={values.leads[i]?.userId ?? ""} error={e[`lead_user_${i + 1}`]}>{options}</SelectField>
            <Field name={`lead_phone_${i + 1}`} label={`Lead ${i + 1}'s WhatsApp`} type="tel" inputMode="tel" defaultValue={values.leads[i]?.phone ?? ""} error={e[`lead_${i + 1}_phone`]} />
          </div>
        ))}
      </fieldset>
      <div className="sm:max-w-xs">
        <Field name="open_within" label="Send to the principal if not opened within (minutes)" type="number" min={5} max={240} inputMode="numeric" defaultValue={values.openWithin} error={e.open_within} />
      </div>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save safety leads"}</Button>
    </form>
  );
}
