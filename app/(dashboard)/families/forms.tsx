"use client";

import { useActionState, useState } from "react";
import { Pencil, Plus, QrCode as QrIcon, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, useActionFeedback, withSuccessToast, type ActionState } from "@/components/forms/field";
import { BLANK_CHILD, ChildFields, type ChildValues } from "@/components/church/family-form";
import { QrCode } from "@/components/pickup/qr-code";
import { changeJoinForm, markRegular, saveChild, saveParent, sendPass, updateFamily } from "./actions";

export function FamilyDialog({ family }: { family: { id: string; family_name: string; first_timer: boolean } }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<ActionState, FormData>(updateFamily, {});
  useActionFeedback(state, () => setOpen(false));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="outline"><Pencil className="size-4" aria-hidden /> Edit family</Button></DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader><DialogTitle>Edit the {family.family_name} family</DialogTitle><DialogDescription>Children and parents are edited in their own sections.</DialogDescription></DialogHeader>
          <input type="hidden" name="id" value={family.id} />
          <FormError state={state} />
          <Field id="edit-family-name" name="family_name" label="Family name" defaultValue={family.family_name} error={state.errors?.family_name} required />
          <label className="flex items-center gap-3 text-sm font-medium text-ink">
            <input type="checkbox" name="first_timer" defaultChecked={family.first_timer} className="size-4 accent-[var(--brand)]" /> First-time visitors
          </label>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A pass for one service day, in place of a card: sent on WhatsApp, and shown here to scan with the parent's phone. */
export function PassDialog({ id, name, hasPass }: { id: string; name: string; hasPass: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<ActionState, FormData>(sendPass, {});
  const made = state.data as { link: string; queued: boolean } | undefined;
  const link = made?.link;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="ghost" size="sm"><QrIcon className="size-4" aria-hidden /> {hasPass ? "New day pass" : "Day pass"}</Button></DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Day pass for {name}</DialogTitle>
            <DialogDescription>{made ? `Ask them to point their phone's camera at this. Their pass opens on their phone.${made.queued ? " We are sending them the link too." : ""}` : `Works like a family card for the next service only: check-in and pickup. We send them the link.${hasPass ? " The pass they have now stops working." : ""}`}</DialogDescription>
          </DialogHeader>
          {link && <div className="flex justify-center"><QrCode value={link} size={240} label={`Day pass for ${name}`} /></div>}
          <input type="hidden" name="id" value={id} />
          <FormError state={state} />
          <DialogFooter>{link
            ? <Button type="button" onClick={() => setOpen(false)}>Done</Button>
            : <Button type="submit" disabled={pending}>{pending ? "Making…" : "Make the pass"}</Button>}</DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ChildDialog({ familyId, child, surname }: { familyId: string; child?: ChildValues & { id: string }; surname?: string }) {
  const blank = { ...BLANK_CHILD, last_name: surname ?? "" };
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<ChildValues>(child ?? blank);
  const [state, action, pending] = useActionState<ActionState, FormData>(saveChild, {});
  useActionFeedback(state, () => { setOpen(false); if (!child) setValue(blank); });
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setValue(child ?? blank); }}>
      <DialogTrigger asChild>
        {child
          ? <Button variant="ghost" size="sm" aria-label={`Edit ${child.first_name}`}><Pencil className="size-4" aria-hidden /> Edit</Button>
          : <Button variant="outline" size="sm"><Plus className="size-4" aria-hidden /> Add a child</Button>}
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{child ? `Edit ${child.first_name}` : "Add a child"}</DialogTitle>
            <DialogDescription>{child ? "Unticking the photo permission deletes their photo." : "Every parent in this family can check them in and collect them."}</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="family_id" value={familyId} />
          {child && <input type="hidden" name="id" value={child.id} />}
          <FormError state={state} />
          <ChildFields id={`child-${child?.id ?? "new"}`} value={value} onChange={setValue} errors={state.errors ?? {}} />
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : child ? "Save" : "Add child"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ParentFormDialog({ familyId, parent }: { familyId: string; parent?: { id: string; name: string; phone: string; relationship: string } }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<ActionState, FormData>(saveParent, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  const key = parent?.id ?? "new";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {parent
          ? <Button variant="ghost" size="sm" aria-label={`Edit ${parent.name}`}><Pencil className="size-4" aria-hidden /> Edit</Button>
          : <Button variant="outline" size="sm"><UserPlus className="size-4" aria-hidden /> Add a parent</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{parent ? `Edit ${parent.name}` : "Add a parent or guardian"}</DialogTitle>
            <DialogDescription>They can check in and collect every child in this family.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="family_id" value={familyId} />
          {parent && <input type="hidden" name="id" value={parent.id} />}
          <FormError state={state} />
          <Field id={`par-name-${key}`} name="name" label="Full name" defaultValue={parent?.name} error={e.name} required />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id={`par-phone-${key}`} name="phone" label="WhatsApp number" type="tel" inputMode="tel" placeholder="0803 123 4567" defaultValue={parent?.phone} error={e.phone} required />
            <Field id={`par-rel-${key}`} name="relationship" label="Relationship (optional)" placeholder="Mother, father, aunt…" maxLength={40} defaultValue={parent?.relationship} error={e.relationship} />
          </div>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A one-button change to the registration form: make the poster, open it or close it. */
export function JoinFormButton({ what, label, primary = false }: { what: "create" | "open" | "close"; label: string; primary?: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(changeJoinForm, {});
  useActionFeedback(state);
  return (
    <form action={action}>
      <input type="hidden" name="what" value={what} />
      <Button type="submit" variant={primary ? "default" : "outline"} disabled={pending}>{pending ? "Working…" : label}</Button>
      {state.errors?._form && <p role="alert" className="mt-2 text-sm text-red-700">{state.errors._form}</p>}
    </form>
  );
}

const regular = withSuccessToast(markRegular);
/** Takes a family off the first-timer list. The card goes away once it succeeds, so the toast can't wait for it. */
export function MarkRegular({ id, family }: { id: string; family: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(regular, {});
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="ghost" disabled={pending} aria-label={`The ${family} family are regulars now`}>{pending ? "Saving…" : "They're regulars now"}</Button>
      {state.errors?._form && <p role="alert" className="mt-1 text-sm text-red-700">{state.errors._form}</p>}
    </form>
  );
}
