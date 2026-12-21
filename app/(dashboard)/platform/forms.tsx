"use client";

import { useActionState, useState } from "react";
import { Pencil } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { Button } from "@/components/ui/button";
import { deleteSchool, setDemoHandled, setSchoolFeatures, updateSchool, type FormState } from "./actions";
import { PLANS, PLAN_LABEL, SCHOOL_PLAN_LABEL, isPlan, planLabel, type Feature, type Plan } from "@/lib/plans";

const PLAN_HINT: Record<Plan, string> = {
  basic: "Gate, alerts, pickup",
  standard: "Adds class and safety automations",
  premium: "Adds everything else",
};
const SCHOOL_PLAN_HINT: Record<Plan, string> = {
  basic: "Gate, pickup, WhatsApp",
  standard: "Adds class tap, wallet, fees, parent portal",
  premium: "Adds the director's report and photos",
};

export type SchoolFeatureRow = { key: Feature; name: string; package: Plan; status: "live" | "coming_soon"; override: boolean | null; on: boolean };

/** Switch single features on or off for one school, on top of its package. */
export function SchoolFeaturesDialog({ school, plan, features }: { school: { id: string; name: string }; plan: Plan; features: SchoolFeatureRow[] }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<FormState, FormData>(setSchoolFeatures, {});
  useActionFeedback(state, () => setOpen(false));
  const exceptions = features.filter((f) => f.override !== null).length;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Features for ${school.name}`}>
          Features{exceptions > 0 && <span className="ml-1 rounded-full bg-accent px-1.5 text-[10px] font-semibold text-ink">{exceptions}</span>}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form action={action} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Features for {school.name}</DialogTitle>
            <DialogDescription>
              On the {PLAN_LABEL[plan]} package. Leave a feature on &ldquo;Package&rdquo; to follow it, or switch it on or off for this school only (a trial, or a feature they don&apos;t want). Changes apply at once.
            </DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={school.id} />
          <FormError state={state} />
          <ul className="divide-y divide-border rounded-lg border border-border">
            {features.map((f) => (
              <li key={f.key} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink">{f.name}{f.status === "coming_soon" && <span className="ml-2 text-xs font-normal text-muted-foreground">coming soon</span>}</p>
                  <p className="text-xs text-muted-foreground">{PLAN_LABEL[f.package]} · now {f.on ? "on" : "off"}</p>
                </div>
                <FeatureSelect f={f} school={school.name} />
              </li>
            ))}
          </ul>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save features"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export type SchoolModuleRow = {
  key: string; name: string; description: string | null; package: Plan; built: boolean; addon: boolean;
  /** This school's own switch, or null when it follows the package. */
  enabled: boolean | null; starts_on: string | null; ends_on: string | null;
  on: boolean; features: SchoolFeatureRow[];
};

const SELECT = "h-9 rounded-md border border-input bg-background px-2 text-sm";

/** A school's modules: follow the package, or on / off with optional dates. Modules still to be built are listed last. */
export function SchoolModulesDialog({ school, plan, modules }: { school: { id: string; name: string }; plan: Plan; modules: SchoolModuleRow[] }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<FormState, FormData>(setSchoolFeatures, {});
  useActionFeedback(state, () => setOpen(false));
  const ready = modules.filter((m) => m.built);
  const later = modules.filter((m) => !m.built);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Modules for ${school.name}`}>
          Modules <span className="ml-1 rounded-full bg-accent px-1.5 text-[10px] font-semibold tabular-nums text-ink">{ready.filter((m) => m.on).length}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <form action={action} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Modules for {school.name}</DialogTitle>
            <DialogDescription>
              On the {SCHOOL_PLAN_LABEL[plan]} package. Switch a module on or off for this school only, with dates if it is a trial or a pause. Changes apply at once, and nothing is deleted when a module is off.
            </DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={school.id} />
          <input type="hidden" name="modules" value="1" />
          <FormError state={state} />
          <ul className="divide-y divide-border rounded-lg border border-border">
            {ready.map((m) => <ModuleItem key={m.key} m={m} school={school.name} />)}
          </ul>
          {later.length > 0 && (
            <section aria-labelledby={`later-${school.id}`}>
              <h3 id={`later-${school.id}`} className="text-sm font-semibold text-ink">Coming soon</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">Not built yet. Only you see these; schools don&apos;t.</p>
              <ul className="mt-2 grid gap-x-4 gap-y-1 text-sm text-muted-foreground sm:grid-cols-2">
                {later.map((m) => <li key={m.key}>{m.name} <span className="text-xs">({SCHOOL_PLAN_LABEL[m.package]})</span></li>)}
              </ul>
            </section>
          )}
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save modules"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ModuleItem({ m, school }: { m: SchoolModuleRow; school: string }) {
  const [choice, setChoice] = useState(m.enabled === null ? "package" : m.enabled ? "on" : "off");
  return (
    <li className="px-3 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-52">
          <p className="font-medium text-ink">{m.name}
            <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${m.on ? "bg-green-100 text-green-900" : "bg-muted text-muted-foreground"}`}>{m.on ? "On now" : "Off now"}</span>
          </p>
          <p className="text-xs text-muted-foreground">{SCHOOL_PLAN_LABEL[m.package]}{m.addon && " · sold as an add-on for this package"}{m.description && ` · ${m.description}`}</p>
        </div>
        <select name={`m_${m.key}`} value={choice} onChange={(e) => setChoice(e.target.value)} aria-label={`${m.name} for ${school}`} className={SELECT}>
          <option value="package">Package</option>
          <option value="on">On</option>
          <option value="off">Off</option>
        </select>
      </div>
      {choice !== "package" && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <label className="flex items-center gap-1.5">From <input type="date" name={`ms_${m.key}`} defaultValue={m.starts_on ?? ""} className={SELECT} /></label>
          <label className="flex items-center gap-1.5">until <input type="date" name={`me_${m.key}`} defaultValue={m.ends_on ?? ""} className={SELECT} /></label>
          <span>Leave empty for no limit. Outside the dates it follows the package.</span>
        </div>
      )}
      {m.features.length > 1 || m.features.some((f) => f.override !== null) ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-brand">Switches inside it ({m.features.filter((f) => f.on).length} of {m.features.length} on)</summary>
          <ul className="mt-1 divide-y divide-border border-l-2 border-border pl-3">
            {m.features.map((f) => (
              <li key={f.key} className="flex items-center gap-3 py-1.5">
                <span className="min-w-0 flex-1 text-ink">{f.name} <span className="text-xs text-muted-foreground">{SCHOOL_PLAN_LABEL[f.package]} · now {f.on ? "on" : "off"}</span></span>
                <FeatureSelect f={f} school={school} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

function FeatureSelect({ f, school }: { f: SchoolFeatureRow; school: string }) {
  return (
    <select name={`f_${f.key}`} defaultValue={f.override === null ? "package" : f.override ? "on" : "off"} aria-label={`${f.name} for ${school}`} className={SELECT}>
      <option value="package">Package</option>
      <option value="on">On</option>
      <option value="off">Off</option>
    </select>
  );
}

const KINDS = [
  { key: "school", label: "School", hint: "Pupils, parents and staff" },
  { key: "organisation", label: "Organisation", hint: "An office or company: staff only" },
  { key: "church", label: "Church", hint: "Children's check-in: families, rooms, services" },
] as const;
export type Kind = (typeof KINDS)[number]["key"];

const CHOICE = "cursor-pointer rounded-lg border border-border px-3 py-2.5 text-sm has-[:checked]:border-brand has-[:checked]:bg-accent has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50";

export function KindChoice({ name, value, defaultValue, onChange, idPrefix }: { name: string; value?: Kind; defaultValue?: Kind; onChange?: (k: Kind) => void; idPrefix: string }) {
  return (
    <div className="space-y-1.5">
      <span className="text-sm font-medium text-ink">Type</span>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Type">
        {KINDS.map((k) => (
          <label key={k.key} htmlFor={`${idPrefix}-kind-${k.key}`} className={CHOICE}>
            <input id={`${idPrefix}-kind-${k.key}`} type="radio" name={name} value={k.key} {...(onChange ? { checked: value === k.key, onChange: () => onChange(k.key) } : { defaultChecked: defaultValue === k.key })} className="sr-only" />
            <span className="block font-medium text-ink">{k.label}</span>
            <span className="block text-xs text-muted-foreground">{k.hint}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

export function PackageChoice({ kind, defaultValue, error }: { kind: string | null | undefined; defaultValue: Plan; error?: string }) {
  return (
    <div className="space-y-1.5">
      <span className="text-sm font-medium text-ink">Package</span>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Package">
        {PLANS.map((p) => (
          <label key={p} className={CHOICE}>
            <input type="radio" name="plan" value={p} defaultChecked={defaultValue === p} className="sr-only" />
            <span className="block font-medium text-ink">{planLabel(p, kind)}</span>
            <span className="block text-xs text-muted-foreground">{(kind === "school" ? SCHOOL_PLAN_HINT : PLAN_HINT)[p]}</span>
          </label>
        ))}
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

export function DemoHandledButton({ id, handled }: { id: string; handled: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(setDemoHandled, {});
  return (
    <form action={action} className="inline">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="handled" value={handled ? "0" : "1"} />
      <Button type="submit" size="sm" variant={handled ? "ghost" : "outline"} disabled={pending}>
        {handled ? "Undo" : "Mark as called"}
      </Button>
      {state.errors?._form && <span className="ml-2 text-xs text-red-700">{state.errors._form}</span>}
    </form>
  );
}

type SchoolRow = { id: string; name: string; timezone: string; resumption_time: string; absence_cutoff_time: string; closing_time: string; sms_sender_name: string | null; plan?: string | null; kind?: string | null };

/** Edit a school's name, hours, timezone or SMS sender name. */
export function EditSchoolDialog({ school }: { school: SchoolRow }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<FormState, FormData>(updateSchool, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  const id = (n: string) => `edit-${school.id}-${n}`;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Edit ${school.name}`}><Pencil className="size-4" aria-hidden /> Edit</Button>
      </DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Edit {school.name}</DialogTitle>
            <DialogDescription>Changes apply straight away, including on the school&apos;s kiosks.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={school.id} />
          <FormError state={state} />
          <KindChoice name="kind" defaultValue={school.kind === "organisation" || school.kind === "church" ? school.kind : "school"} idPrefix={school.id} />
          <Field id={id("name")} name="name" label="Name" defaultValue={school.name} error={e.name} required />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field id={id("res")} name="resumption_time" label="Resumption" type="time" defaultValue={school.resumption_time.slice(0, 5)} error={e.resumption_time} required />
            <Field id={id("cut")} name="absence_cutoff_time" label="Absence cutoff" type="time" defaultValue={school.absence_cutoff_time.slice(0, 5)} error={e.absence_cutoff_time} required />
            <Field id={id("close")} name="closing_time" label="Closing" type="time" defaultValue={school.closing_time.slice(0, 5)} error={e.closing_time} required />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id={id("tz")} name="timezone" label="Timezone" defaultValue={school.timezone} error={e.timezone} required />
            <Field id={id("sms")} name="sms_sender_name" label="SMS sender name (only if SMS is turned on)" maxLength={11} defaultValue={school.sms_sender_name ?? ""} error={e.sms_sender_name} />
          </div>
          <PackageChoice kind={school.kind ?? "school"} defaultValue={isPlan(school.plan) ? school.plan : "standard"} error={e.plan} />
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save school"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteSchoolButton({ school }: { school: { id: string; name: string } }) {
  return (
    <ConfirmDelete action={deleteSchool} id={school.id} label="Delete" title={`Delete ${school.name}?`} confirmText={school.name}
      body={<>
        <p>This permanently deletes the school and <strong>everything in it</strong>: students, staff, attendance, cards, kiosks, photos and every login for this school. It can&apos;t be undone.</p>
        <p>Schools with invoices or payments on record can&apos;t be deleted.</p>
      </>} />
  );
}
