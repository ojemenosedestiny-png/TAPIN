"use client";

import { startTransition, useActionState, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Field, FormError } from "@/components/forms/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { schoolAddress } from "@/lib/school-site";
import { createSchool, type FormState } from "../actions";
import { ColourField, LookPreview } from "../branding";
import { KindChoice, PackageChoice, type Kind } from "../forms";
import { LogoPicker } from "../logo";
import { InvitePanel } from "../people";

function Part({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={title} className="grid gap-x-10 gap-y-4 border-t border-border py-7 first:border-t-0 first:pt-0 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <div>
        <h2 className="font-heading text-base font-semibold text-ink">{title}</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">{hint}</p>
      </div>
      <div className="min-w-0 space-y-4">{children}</div>
    </div>
  );
}

export function CreateSchoolForm() {
  const [round, setRound] = useState(0);
  return <Form key={round} again={() => setRound((r) => r + 1)} />;
}

function Form({ again }: { again: () => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createSchool, {});
  const [kind, setKind] = useState<Kind>("school");
  const [slug, setSlug] = useState("");
  const [primary, setPrimary] = useState("");
  const [accent, setAccent] = useState("");
  const e = state.errors ?? {};
  if (state.schoolId) {
    return (
      <div className="surface max-w-2xl space-y-5 rounded-xl p-6 shadow-sm">
        <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">{state.ok}</p>
        {state.invite && <InvitePanel invite={state.invite} />}
        <div className="flex flex-wrap gap-2">
          <Button asChild variant={state.invite ? "outline" : "default"}><Link href={`/platform/schools/${state.schoolId}`}>Open its page</Link></Button>
          <Button type="button" variant="ghost" onClick={again}>Add another</Button>
        </div>
      </div>
    );
  }
  // onSubmit rather than action: React empties a form after an action, and one small mistake would lose everything typed.
  const submit = (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    startTransition(() => action(fd));
  };
  return (
    <form onSubmit={submit} className="surface rounded-xl p-6 shadow-sm sm:p-8" noValidate>
      <Part title="Name and type" hint="The name shows on cards, messages and every page.">
        <KindChoice name="kind" value={kind} onChange={setKind} idPrefix="new" />
        <Field name="name" label="Name" error={e.name} required />
      </Part>
      <Part title="Package" hint="You can switch single features on or off afterwards, on its page.">
        <PackageChoice kind={kind} defaultValue="standard" error={e.plan} />
      </Part>
      <Part title="Address and look" hint="Leave the colours empty to use TapIn's own.">
        <div className="space-y-1.5">
          <Label htmlFor="slug">Web address</Label>
          <Input id="slug" name="slug" value={slug} maxLength={32} placeholder="emerald" spellCheck={false} autoCapitalize="none" autoComplete="off" aria-invalid={!!e.slug} onChange={(x) => setSlug(x.target.value.toLowerCase())} />
          <p className="text-xs text-muted-foreground">{slug ? <>People will open <strong className="font-semibold text-ink">{schoolAddress(slug)}</strong>.</> : "One short word. Leave empty to use TapIn's own address for now."}</p>
          {e.slug && <p className="text-sm text-red-700">{e.slug}</p>}
        </div>
        <LogoPicker error={e.logo} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <ColourField id="primary_color" name="primary_color" label="Main colour" value={primary} fallback="#0f766e" error={e.primary_color} onChange={setPrimary} />
          <ColourField id="accent_color" name="accent_color" label="Second colour" value={accent} fallback="#f59e0b" error={e.accent_color} onChange={setAccent} />
        </div>
        <LookPreview primary={primary} accent={accent} />
        <Field name="motto" label="Motto" maxLength={120} error={e.motto} />
      </Part>
      <Part title="Contact" hint="The phone number shows on the sign-in page.">
        <Field name="address" label="Address" maxLength={200} error={e.address} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field name="phone" label="Phone" type="tel" placeholder="0803 123 4567" error={e.phone} />
          <Field name="email" label="Email" type="email" error={e.email} />
        </div>
      </Part>
      <Part title="Hours" hint="When people arrive and leave. They can change these later.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field name="resumption_time" label="Resumption" type="time" defaultValue="07:45" error={e.resumption_time} required />
          <Field name="absence_cutoff_time" label="Absence cutoff" type="time" defaultValue="09:00" error={e.absence_cutoff_time} required />
          <Field name="closing_time" label="Closing" type="time" defaultValue="14:00" error={e.closing_time} required />
        </div>
        <Field name="timezone" label="Timezone" defaultValue="Africa/Lagos" error={e.timezone} required className="sm:max-w-xs" />
      </Part>
      <Part title={kind === "school" ? "Director's login" : "Admin's login"} hint="You get a link to send them on WhatsApp, and they choose their own password. Leave it empty to add them later.">
        <Field name="director_name" label="Full name" autoComplete="off" error={e.director_name} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field name="director_email" label="Login email" type="email" autoComplete="off" error={e.director_email} />
          <Field name="director_phone" label="WhatsApp number" type="tel" autoComplete="off" placeholder="0803 123 4567" error={e.director_phone} />
        </div>
      </Part>
      <div className="flex flex-wrap items-center gap-4 border-t border-border pt-6">
        <Button type="submit" disabled={pending}>{pending ? "Creating…" : `Create ${kind}`}</Button>
        <FormError state={state} />
      </div>
    </form>
  );
}
