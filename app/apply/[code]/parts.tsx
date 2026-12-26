"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { FileText, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { documentPhoto } from "@/lib/image";
import { deleteDocument, payFormFee, uploadDocument } from "../actions";

export function PayFee({ code, feeText }: { code: string; feeText: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(payFormFee, {});
  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      <input type="hidden" name="code" value={code} />
      <Button type="submit" className="motion-press h-11 w-full" disabled={pending}>{pending ? "Opening the payment page…" : `Pay ${feeText}`}</Button>
      <p className="text-center text-xs text-muted-foreground">Card, bank transfer or USSD on Flutterwave&apos;s secure page. TapIn never sees your card.</p>
    </form>
  );
}

/** One document at a time. Big phone photos are made smaller here first, so they fit. */
export function AddDocument({ code, asked, missing }: { code: string; asked: string[]; missing: string[] }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(uploadDocument, {});
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useActionFeedback(state, () => { form.current?.reset(); setFile(null); });
  const options = [...asked, "Other"];

  return (
    <form
      ref={form} noValidate className="space-y-4"
      onSubmit={async (ev) => {
        ev.preventDefault();
        const d = new FormData(ev.currentTarget);
        const f = d.get("file");
        if (f instanceof File && f.size > 0) {
          setBusy(true);
          try { d.set("file", await documentPhoto(f)); } catch { /* sent as it is; the server explains if it's too big */ } finally { setBusy(false); }
        }
        startTransition(() => action(d));
      }}
    >
      <FormError state={state} />
      <input type="hidden" name="code" value={code} />
      <SelectField name="label" label="Which document" defaultValue={missing[0] ?? options[0]} className="[&_select]:h-11 md:[&_select]:h-10">
        {options.map((o) => <option key={o}>{o}</option>)}
      </SelectField>
      <div className="space-y-1.5">
        <label htmlFor="file" className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-input px-4 py-4 text-sm transition-colors hover:border-brand focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand"><Upload className="size-5" /></span>
          <span className="min-w-0">
            <span className="block truncate font-medium text-ink">{file ?? "Take a photo or choose a file"}</span>
            <span className="block text-xs text-muted-foreground">Photo or PDF, up to 4 MB</span>
          </span>
          <input id="file" name="file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="sr-only"
            onChange={(ev) => setFile(ev.currentTarget.files?.[0]?.name ?? null)} aria-invalid={!!state.errors?.file} />
        </label>
        {state.errors?.file && <p className="text-sm text-red-700">{state.errors.file}</p>}
      </div>
      <Button type="submit" variant="outline" className="h-11 w-full md:h-10" disabled={pending || busy || !file}>
        {busy ? "Preparing the photo…" : pending ? "Uploading…" : "Upload"}
      </Button>
    </form>
  );
}

export function DocumentRow({ code, id, label, name, canRemove }: { code: string; id: string; label: string; name: string; canRemove: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(deleteDocument, {});
  return (
    <li className="flex items-center gap-3 py-3">
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><FileText className="size-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{label}</span>
        <span className="block truncate text-xs text-muted-foreground">{name}</span>
        {state.errors?._form && <span role="alert" className="block text-xs text-red-700">{state.errors._form}</span>}
      </span>
      {canRemove && (
        <form action={action}>
          <input type="hidden" name="code" value={code} />
          <input type="hidden" name="id" value={id} />
          <Button type="submit" variant="ghost" size="icon" className="size-9" disabled={pending} aria-label={`Remove ${label}`}><X className="size-4" /></Button>
        </form>
      )}
    </li>
  );
}
