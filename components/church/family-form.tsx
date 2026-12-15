"use client";

import { useActionState, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FormError, type ActionState } from "@/components/forms/field";

type Parent = { key: number; name: string; phone: string; relationship: string };
export type ChildValues = { first_name: string; last_name: string; date_of_birth: string; allergy_note: string; medical_note: string; photo_ok: boolean };
type Child = ChildValues & { key: number };

export const BLANK_CHILD: ChildValues = { first_name: "", last_name: "", date_of_birth: "", allergy_note: "", medical_note: "", photo_ok: false };

/** One child's details. Used by the registration form and by the edit dialog on the family's page. */
export function ChildFields({ id, value, onChange, errors, prefix = "" }: { id: string; value: ChildValues; onChange: (v: ChildValues) => void; errors: Record<string, string>; prefix?: string }) {
  const set = <K extends keyof ChildValues>(k: K, v: ChildValues[K]) => onChange({ ...value, [k]: v });
  const err = (k: string) => errors[`${prefix}${k}`];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field id={`${id}-first`} name="first_name" label="First name" value={value.first_name} onChange={(e) => set("first_name", e.target.value)} error={err("first_name")} autoComplete="off" required />
        <Field id={`${id}-last`} name="last_name" label="Surname" value={value.last_name} onChange={(e) => set("last_name", e.target.value)} error={err("last_name")} autoComplete="off" required />
      </div>
      <Field id={`${id}-dob`} name="date_of_birth" label="Date of birth" type="date" value={value.date_of_birth} onChange={(e) => set("date_of_birth", e.target.value)} error={err("date_of_birth")}
        hint="Puts them in the right room for their age." required />
      <Field id={`${id}-allergy`} name="allergy_note" label="Allergies (leave empty if none)" value={value.allergy_note} maxLength={200} placeholder="e.g. Groundnuts"
        onChange={(e) => set("allergy_note", e.target.value)} error={err("allergy_note")} autoComplete="off" />
      <Field id={`${id}-medical`} name="medical_note" label="Anything medical the workers should know (optional)" value={value.medical_note} maxLength={500} placeholder="e.g. Asthma: inhaler in the bag"
        onChange={(e) => set("medical_note", e.target.value)} error={err("medical_note")} autoComplete="off" />
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" name="photo_ok" checked={value.photo_ok} onChange={(e) => set("photo_ok", e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" />
        <span><span className="font-medium text-ink">The church may keep a photo of this child.</span> <span className="text-muted-foreground">Optional. Only used to recognise them at check-in and pickup.</span></span>
      </label>
    </div>
  );
}

/** Registers a family: at the welcome desk, or by the family themselves from the QR poster. */
export function FamilyForm({ action, submitLabel, publicForm = false, churchName, hidden = {} }: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  submitLabel: string;
  publicForm?: boolean;
  churchName?: string;
  hidden?: Record<string, string>;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {});
  const nextKey = useRef(1);
  const [familyName, setFamilyName] = useState("");
  const [firstTimer, setFirstTimer] = useState(false);
  const [agree, setAgree] = useState(false);
  const [parents, setParents] = useState<Parent[]>([{ key: 0, name: "", phone: "", relationship: "" }]);
  const [children, setChildren] = useState<Child[]>([{ ...BLANK_CHILD, key: 0 }]);
  const e = state.errors ?? {};

  if (state.ok && publicForm) {
    return (
      <div role="status" className="surface rounded-2xl p-6 text-center sm:p-8">
        <p className="font-heading text-xl font-semibold text-ink">Thank you</p>
        <p className="mt-2 text-muted-foreground">{state.ok}</p>
      </div>
    );
  }

  const payload = JSON.stringify({
    family_name: familyName, first_timer: firstTimer,
    parents: parents.map(({ name, phone, relationship }) => ({ name, phone, relationship })),
    children: children.map((c) => ({ first_name: c.first_name, last_name: c.last_name, date_of_birth: c.date_of_birth, allergy_note: c.allergy_note, medical_note: c.medical_note, photo_ok: c.photo_ok })),
  });
  const setParent = (key: number, patch: Partial<Parent>) => setParents((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  const row = "space-y-4 border-t border-border pt-5 first-of-type:border-t-0 first-of-type:pt-0";

  return (
    <form action={formAction} className="space-y-6" noValidate>
      <input type="hidden" name="family" value={payload} />
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}

      <section className="surface space-y-4 rounded-2xl p-5 sm:p-6">
        <Field id="family-name" name="family_name_input" label="Family name" placeholder="e.g. Okafor" value={familyName} onChange={(ev) => setFamilyName(ev.target.value)} error={e.family_name} autoComplete="off" required />
        <label className="flex items-center gap-3 text-sm font-medium text-ink">
          <input type="checkbox" checked={firstTimer} onChange={(ev) => setFirstTimer(ev.target.checked)} className="size-4 shrink-0 accent-[var(--brand)]" />
          {publicForm ? `This is our first time${churchName ? ` at ${churchName}` : ""}` : "First-time visitors"}
        </label>
      </section>

      <section className="surface rounded-2xl p-5 sm:p-6" aria-labelledby="parents-h">
        <h2 id="parents-h" className="mb-4 font-heading text-lg font-semibold text-ink">Parents and guardians</h2>
        {e.parents && <p className="mb-3 text-sm text-red-700">{e.parents}</p>}
        <div className="space-y-5">
          {parents.map((p, i) => (
            <div key={p.key} role="group" aria-label={`Parent ${i + 1}`} className={row}>
              <div className="flex min-h-8 items-center justify-between">
                <p className="text-sm font-semibold text-ink">Parent {i + 1}</p>
                {parents.length > 1 && <Button type="button" variant="ghost" size="sm" className="text-red-700" aria-label={`Remove parent ${i + 1}`} onClick={() => setParents((l) => l.filter((x) => x.key !== p.key))}><Trash2 className="size-4" aria-hidden /> Remove</Button>}
              </div>
              <Field id={`p${p.key}-name`} name="parent_name" label="Full name" value={p.name} onChange={(ev) => setParent(p.key, { name: ev.target.value })} error={e[`parents.${i}.name`]} autoComplete={publicForm && i === 0 ? "name" : "off"} required />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field id={`p${p.key}-phone`} name="parent_phone" label="WhatsApp number" type="tel" inputMode="tel" placeholder="0803 123 4567" value={p.phone} onChange={(ev) => setParent(p.key, { phone: ev.target.value })} error={e[`parents.${i}.phone`]} autoComplete={publicForm && i === 0 ? "tel" : "off"} required />
                <Field id={`p${p.key}-rel`} name="parent_relationship" label="Relationship (optional)" placeholder="Mother, father, aunt…" value={p.relationship} maxLength={40} onChange={(ev) => setParent(p.key, { relationship: ev.target.value })} error={e[`parents.${i}.relationship`]} autoComplete="off" />
              </div>
            </div>
          ))}
        </div>
        {parents.length < 4 && <Button type="button" variant="outline" size="sm" className="mt-5" onClick={() => { const key = nextKey.current++; setParents((l) => [...l, { key, name: "", phone: "", relationship: "" }]); }}><Plus className="size-4" aria-hidden /> Add another parent</Button>}
      </section>

      <section className="surface rounded-2xl p-5 sm:p-6" aria-labelledby="children-h">
        <h2 id="children-h" className="mb-4 font-heading text-lg font-semibold text-ink">Children</h2>
        {e.children && <p className="mb-3 text-sm text-red-700">{e.children}</p>}
        <div className="space-y-5">
          {children.map((c, i) => (
            <div key={c.key} role="group" aria-label={`Child ${i + 1}`} className={row}>
              <div className="flex min-h-8 items-center justify-between">
                <p className="text-sm font-semibold text-ink">Child {i + 1}</p>
                {children.length > 1 && <Button type="button" variant="ghost" size="sm" className="text-red-700" aria-label={`Remove child ${i + 1}`} onClick={() => setChildren((l) => l.filter((x) => x.key !== c.key))}><Trash2 className="size-4" aria-hidden /> Remove</Button>}
              </div>
              <ChildFields id={`c${c.key}`} value={c} errors={e} prefix={`children.${i}.`} onChange={(v) => setChildren((l) => l.map((x) => (x.key === c.key ? { ...v, key: c.key } : x)))} />
            </div>
          ))}
        </div>
        {children.length < 12 && <Button type="button" variant="outline" size="sm" className="mt-5" onClick={() => { const key = nextKey.current++; setChildren((l) => [...l, { ...BLANK_CHILD, last_name: l[0]?.last_name || familyName, key }]); }}><Plus className="size-4" aria-hidden /> Add another child</Button>}
      </section>

      {publicForm && (
        <div className="space-y-2">
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" name="agree" checked={agree} onChange={(ev) => setAgree(ev.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" />
            <span className="text-ink">I am a parent or guardian of these children, and I agree that {churchName ?? "the church"} may keep these details to check them in and return them safely.</span>
          </label>
          <p className="pl-7 text-sm"><a href="/privacy" target="_blank" className="font-medium text-brand underline">Privacy notice</a></p>
          {e.agree && <p className="text-sm text-red-700">{e.agree}</p>}
          <div aria-hidden className="sr-only"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
        </div>
      )}
      <FormError state={state} />
      {Object.keys(e).some((k) => k !== "_form") && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">Please check the fields marked in red.</p>}
      <Button type="submit" disabled={pending} className={publicForm ? "h-12 w-full text-base" : undefined}>{pending ? "Saving…" : submitLabel}</Button>
    </form>
  );
}
