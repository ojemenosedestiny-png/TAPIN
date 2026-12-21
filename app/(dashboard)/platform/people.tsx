"use client";

import { useActionState, useState } from "react";
import { KeyRound, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField } from "@/components/forms/field";
import { createSchoolUser, newInvite, type FormState } from "./actions";

type School = { id: string; name: string; kind: string };

export { InvitePanel } from "@/components/forms/invite-panel";
import { InvitePanel } from "@/components/forms/invite-panel";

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
        <DialogDescription>For choosing a password. Any link sent before stops working. It goes to them by WhatsApp when TapIn can send it; otherwise you get it here to send.</DialogDescription>
      </DialogHeader>
      <input type="hidden" name="id" value={schoolId} />
      <input type="hidden" name="user_id" value={person.id} />
      <FormError state={state} />
      {state.ok && !state.invite && <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">{state.ok}</p>}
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
