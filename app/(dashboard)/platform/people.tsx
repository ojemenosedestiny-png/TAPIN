"use client";

import { useActionState, useState } from "react";
import { Copy, KeyRound, MessageCircle, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField } from "@/components/forms/field";
import type { Invite } from "@/lib/invites";
import { createSchoolUser, newInvite, type FormState } from "./actions";

type School = { id: string; name: string; kind: string };

/** A set-password link, shown once, with a ready WhatsApp message. TapIn's own team presses send. */
export function InvitePanel({ invite }: { invite: Invite }) {
  const copy = () => navigator.clipboard.writeText(invite.link).then(() => toast.success("Link copied."), () => toast.error("Could not copy. Select the link instead."));
  const to = invite.phone ? invite.phone.replace(/\D/g, "") : "";
  return (
    <div className="space-y-3 rounded-xl border border-brand/25 bg-brand-light/60 p-4">
      <div>
        <p className="text-sm font-semibold text-ink">Link for {invite.name}</p>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">They choose their own password with it. It works once and lasts 7 days. Copy or send it now: it isn&apos;t shown again.</p>
      </div>
      <p className="break-all rounded-lg bg-card px-3 py-2 font-mono text-xs text-ink select-all">{invite.link}</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm"><a href={`https://wa.me/${to}?text=${encodeURIComponent(invite.message)}`} target="_blank" rel="noreferrer"><MessageCircle className="size-4" aria-hidden /> Open in WhatsApp</a></Button>
        <Button type="button" size="sm" variant="outline" onClick={copy}><Copy className="size-4" aria-hidden /> Copy link</Button>
      </div>
    </div>
  );
}

function AddLoginForm({ school, close }: { school: School; close: () => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createSchoolUser, {});
  const e = state.errors ?? {};
  const isSchool = school.kind === "school";
  return (
    <form action={action} className="space-y-4" noValidate>
      <DialogHeader>
        <DialogTitle>Add a login</DialogTitle>
        <DialogDescription>{school.name}. You get a link to send them, and they choose their own password.</DialogDescription>
      </DialogHeader>
      {state.ok ? (
        <>
          <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">{state.ok}</p>
          {state.invite && <InvitePanel invite={state.invite} />}
        </>
      ) : (
        <>
          <input type="hidden" name="id" value={school.id} />
          <FormError state={state} />
          <Field id="login-name" name="name" label="Full name" autoComplete="off" error={e.name} required />
          <Field id="login-email" name="email" label="Email" type="email" autoComplete="off" error={e.email} required />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id="login-phone" name="phone" label="WhatsApp number" type="tel" autoComplete="off" placeholder="0803 123 4567" error={e.phone} />
            <SelectField id="login-role" name="role" label="Role" error={e.role} defaultValue={isSchool ? "director" : "school_admin"}>
              {isSchool && <option value="director">Director</option>}
              <option value="school_admin">{isSchool ? "School admin" : "Admin"}</option>
              {isSchool && <option value="teacher">Teacher</option>}
            </SelectField>
          </div>
        </>
      )}
      <DialogFooter>{state.ok
        ? <Button type="button" onClick={close}>Done</Button>
        : <Button type="submit" disabled={pending}>{pending ? "Adding…" : "Add login"}</Button>}</DialogFooter>
    </form>
  );
}

export function AddLoginDialog({ school }: { school: School }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><UserPlus className="size-4" aria-hidden /> Add a login</Button></DialogTrigger>
      {/* Mounted afresh each time, so an old link never shows again. */}
      <DialogContent>{open && <AddLoginForm school={school} close={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}

function NewLinkForm({ schoolId, person, close }: { schoolId: string; person: { id: string; name: string }; close: () => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(newInvite, {});
  return (
    <form action={action} className="space-y-4">
      <DialogHeader>
        <DialogTitle>New link for {person.name}</DialogTitle>
        <DialogDescription>For choosing a password. Any link you sent before stops working.</DialogDescription>
      </DialogHeader>
      <input type="hidden" name="id" value={schoolId} />
      <input type="hidden" name="user_id" value={person.id} />
      <FormError state={state} />
      {state.invite && <InvitePanel invite={state.invite} />}
      <DialogFooter>{state.ok
        ? <Button type="button" onClick={close}>Done</Button>
        : <Button type="submit" disabled={pending}>{pending ? "Making…" : "Make the link"}</Button>}</DialogFooter>
    </form>
  );
}

export function NewLinkDialog({ schoolId, person }: { schoolId: string; person: { id: string; name: string } }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline" aria-label={`New link for ${person.name}`}><KeyRound className="size-4" aria-hidden /> New link</Button></DialogTrigger>
      <DialogContent>{open && <NewLinkForm schoolId={schoolId} person={person} close={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}
