"use client";

import { useActionState, useState } from "react";
import { Palette } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { brandColours, isColour, panelColour } from "@/lib/brand";
import { schoolAddress } from "@/lib/school-site";
import type { FormState } from "./actions";
import { saveBranding } from "./branding-actions";

export type BrandingRow = { slug: string | null; motto: string | null; primary_color: string | null; accent_color: string | null; address: string | null; phone: string | null; email: string | null };

/** The colour box and its code. Empty means TapIn's own colour. */
export function ColourField({ id, name, label, value, fallback, error, onChange }: { id: string; name: string; label: string; value: string; fallback: string; error?: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <input type="color" aria-label={`Pick the ${label.toLowerCase()}`} value={isColour(value) ? value : fallback} onChange={(e) => onChange(e.target.value)} className="h-9 w-11 shrink-0 cursor-pointer rounded-md border border-input bg-background p-1" />
        <Input id={id} name={name} value={value} maxLength={7} placeholder="TapIn's own" spellCheck={false} autoComplete="off" aria-invalid={!!error} onChange={(e) => onChange(e.target.value.trim().toLowerCase())} />
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

/** How the colours will look on the sign-in page. */
export function LookPreview({ primary, accent }: { primary: string; accent: string }) {
  const { light } = brandColours(primary || null, accent || null);
  const main = light["--brand"] ?? "#0f766e";
  return (
    <>
      <div aria-hidden className="flex items-center gap-4 rounded-xl p-4" style={{ background: panelColour(primary || null) }}>
        <span className="rounded-lg px-4 py-2 text-sm font-semibold text-white" style={{ background: main, boxShadow: `0 0 0 3px ${light["--ring"] ?? "#f59e0b"}` }}>Sign in</span>
        <span className="rounded-lg bg-white px-3 py-2 text-sm font-medium" style={{ color: main }}>Forgot password?</span>
        <span className="text-xs text-white/70">Preview</span>
      </div>
      {isColour(primary) && main !== primary && <p className="text-xs text-muted-foreground">Darkened a little so white text stays easy to read.</p>}
    </>
  );
}

/** A school's own web address, colours, motto and contact details. */
export function BrandingDialog({ school, branding }: { school: { id: string; name: string }; branding: BrandingRow }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<FormState, FormData>(saveBranding, {});
  useActionFeedback(state, () => setOpen(false));
  const [slug, setSlug] = useState(branding.slug ?? "");
  const [primary, setPrimary] = useState(branding.primary_color ?? "");
  const [accent, setAccent] = useState(branding.accent_color ?? "");
  const e = state.errors ?? {};
  const id = (n: string) => `look-${school.id}-${n}`;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Address and look for ${school.name}`}><Palette className="size-4" aria-hidden /> Edit</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Address and look</DialogTitle>
            <DialogDescription>{school.name}</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={school.id} />
          <FormError state={state} />
          <div className="space-y-1.5">
            <Label htmlFor={id("slug")}>Web address</Label>
            <Input id={id("slug")} name="slug" value={slug} maxLength={32} placeholder="emerald" spellCheck={false} autoCapitalize="none" autoComplete="off" aria-invalid={!!e.slug} onChange={(x) => setSlug(x.target.value.toLowerCase())} />
            <p className="text-xs text-muted-foreground">
              {slug ? <>People will open <strong className="font-semibold text-ink">{schoolAddress(slug)}</strong>.</> : "Leave empty to use TapIn's own address."}
              {branding.slug && slug !== branding.slug && " The old address will stop working."}
            </p>
            {e.slug && <p className="text-sm text-red-700">{e.slug}</p>}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <ColourField id={id("primary")} name="primary_color" label="Main colour" value={primary} fallback="#0f766e" error={e.primary_color} onChange={setPrimary} />
            <ColourField id={id("accent")} name="accent_color" label="Second colour" value={accent} fallback="#f59e0b" error={e.accent_color} onChange={setAccent} />
          </div>
          <LookPreview primary={primary} accent={accent} />
          <Field id={id("motto")} name="motto" label="Motto" maxLength={120} defaultValue={branding.motto ?? ""} error={e.motto} />
          <Field id={id("address")} name="address" label="School address" maxLength={200} defaultValue={branding.address ?? ""} error={e.address} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id={id("phone")} name="phone" label="Phone (shown on the sign-in page)" type="tel" defaultValue={branding.phone ?? ""} error={e.phone} />
            <Field id={id("email")} name="email" label="Email" type="email" defaultValue={branding.email ?? ""} error={e.email} />
          </div>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
