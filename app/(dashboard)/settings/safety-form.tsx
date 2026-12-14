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
  affectedTemplate: string;
  involvedTemplate: string;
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
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-ink">Incident notices to parents (sent only when a safety lead chooses to)</legend>
        {([["incident_affected_template", "To parents of a child who was affected", values.affectedTemplate], ["incident_involved_template", "To parents of a child who was involved", values.involvedTemplate]] as const).map(([name, label, v]) => (
          <div key={name} className="space-y-1.5">
            <label htmlFor={name} className="text-sm text-ink">{label}</label>
            <textarea id={name} name={name} rows={2} maxLength={300} defaultValue={v} className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm" />
            {e[name] && <p className="text-sm text-red-700">{e[name]}</p>}
          </div>
        ))}
        <p className="text-xs text-muted-foreground">Use {"{first_name}"} for the family&apos;s own child. Never name other children or use labels like &quot;bullying&quot;.</p>
      </fieldset>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save child safety"}</Button>
    </form>
  );
}
