"use client";

import { useActionState, useState } from "react";
import { KeyRound, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError } from "@/components/forms/field";
import { InvitePanel } from "@/components/forms/invite-panel";
import { newTeamLink, sendTeamLinks, type TeamState } from "./actions";

const OK = "rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800";

function NewLinkForm({ member, phone, close }: { member: { key: string; name: string }; phone: string | null; close: () => void }) {
  const [state, action, pending] = useActionState<TeamState, FormData>(newTeamLink, {});
  return (
    <form action={action} className="space-y-4" noValidate>
      <DialogHeader>
        <DialogTitle>New link for {member.name}</DialogTitle>
        <DialogDescription>They choose their own password with it. It works once and lasts 7 days. Any link sent before stops working.</DialogDescription>
      </DialogHeader>
      <input type="hidden" name="id" value={member.key} />
      <FormError state={state} />
      {state.ok && <p role="status" className={OK}>{state.ok}</p>}
      {state.invite && <InvitePanel invite={state.invite} />}
      {!state.ok && <Field name="phone" label="WhatsApp number" type="tel" autoComplete="off" placeholder="0803 123 4567" defaultValue={phone ?? ""} error={state.errors?.phone}
        hint="Leave it as it is, or correct it. Empty: you get the link to send yourself." />}
      <DialogFooter>{state.ok
        ? <Button type="button" onClick={close}>Done</Button>
        : <Button type="submit" disabled={pending}>{pending ? "Sending…" : "Send new link"}</Button>}</DialogFooter>
    </form>
  );
}

/** For someone who hasn't signed in yet. Mounted afresh each time, so an old link never shows again. */
export function NewTeamLinkDialog({ member, phone }: { member: { key: string; name: string }; phone: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline" aria-label={`New link for ${member.name}`}><KeyRound className="size-4" aria-hidden /> New link</Button></DialogTrigger>
      <DialogContent>{open && <NewLinkForm member={member} phone={phone} close={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}

function SendLinksForm({ count, close }: { count: number; close: () => void }) {
  const [state, action, pending] = useActionState<TeamState, FormData>(sendTeamLinks, {});
  return (
    <form action={action} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Send links to the team?</DialogTitle>
        <DialogDescription>
          Everyone who hasn&apos;t signed in yet ({count}) gets their own link by WhatsApp, unless their last link still works.
          Each link works once and lasts 7 days.
        </DialogDescription>
      </DialogHeader>
      <FormError state={state} />
      {state.ok && <p role="status" className={OK}>{state.ok}</p>}
      <DialogFooter>{state.ok
        ? <Button type="button" onClick={close}>Done</Button>
        : <Button type="submit" disabled={pending}>{pending ? "Sending…" : "Send links"}</Button>}</DialogFooter>
    </form>
  );
}

export function SendLinksDialog({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><Send className="size-4" aria-hidden /> Send links</Button></DialogTrigger>
      <DialogContent>{open && <SendLinksForm count={count} close={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}
