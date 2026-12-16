"use client";

import { useActionState, useState } from "react";
import { ArrowRightLeft, Check, MessageCircle } from "lucide-react";
import { PersonAvatar } from "@/components/dashboard/person-avatar";
import { StatusPill, type PillTone } from "@/components/dashboard/status-pill";
import { FormError, useActionFeedback, withSuccessToast, type ActionState } from "@/components/forms/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CALL_LABEL, CALL_REASONS, type CallReason, type CallState, type RoomChild, type RoomCount } from "@/lib/church-room";
import { cn } from "@/lib/utils";
import { callParentNow, moveChild, parentArrived } from "./actions";

// The card or the line goes away once these succeed, so the toast can't wait for it.
const arrived = withSuccessToast(parentArrived);
const move = withSuccessToast(moveChild);

type CallNow = { id: string; reason: CallReason; state: CallState; time: string };

const CALL_PILL: Record<CallState, [PillTone, string]> = {
  sending: ["slate", "Sending"], sent: ["teal", "Sent"], seen: ["green", "Seen"], unseen: ["amber", "Sent, not seen"], failed: ["red", "Not sent"],
};

export function ChildCard({ child: c, call, others, canCall, hall }: { child: RoomChild; call: CallNow | null; others: RoomCount[]; canCall: boolean; hall: boolean }) {
  return (
    <li className={cn("rounded-2xl p-4", c.state === "late" ? "bg-red-50 ring-2 ring-red-600" : "surface")}>
      <div className="flex items-center gap-4">
        <PersonAvatar name={c.first} src={c.photo} size="md" className="size-16 text-lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-semibold leading-tight text-ink">{c.first}</p>
          {c.age && <p className="text-sm text-muted-foreground">{c.age}</p>}
        </div>
        <p className="font-mono text-2xl font-bold text-ink"><span className="sr-only">Code </span>{c.code}</p>
      </div>
      {c.allergy && <p className="mt-3 rounded-xl bg-red-100 px-3 py-2 text-sm text-red-950"><span className="font-semibold">Allergy:</span> {c.allergy}</p>}
      {c.medical && <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950 ring-1 ring-amber-200"><span className="font-semibold">Medical:</span> {c.medical}</p>}
      {call && <CallLine call={call} first={c.first} />}
      <div className="mt-3 flex gap-2">
        {canCall && <CallDialog child={c} again={!!call} hall={hall} />}
        {others.length > 0 && <MoveDialog child={c} others={others} wide={!canCall} />}
      </div>
    </li>
  );
}

function CallLine({ call, first }: { call: CallNow; first: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(arrived, {});
  const [tone, label] = CALL_PILL[call.state];
  return (
    <div className="mt-3 border-t border-border pt-3" aria-live="polite">
      <div className="flex items-center justify-between gap-3">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink">{CALL_LABEL[call.reason]} <StatusPill tone={tone}>{label}</StatusPill> <span className="tabular-nums text-muted-foreground">{call.time}</span></p>
        <form action={action}>
          <input type="hidden" name="call" value={call.id} />
          <Button type="submit" variant="outline" disabled={pending} className="h-11" aria-label={`${first}'s parent is here`}><Check className="size-4" aria-hidden /> Parent is here</Button>
        </form>
      </div>
      <FormError state={state} />
      {(call.state === "unseen" || call.state === "failed") && (
        <p className="mt-2 text-sm font-medium text-red-800">{call.state === "failed" ? "The message didn't go through." : "No parent has opened it yet."} Ask the desk to phone them.</p>
      )}
    </div>
  );
}

function CallDialog({ child, again, hall }: { child: RoomChild; again: boolean; hall: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<ActionState, FormData>(callParentNow, {});
  useActionFeedback(state, () => setOpen(false));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant={again ? "outline" : "default"} className="h-11 flex-1" aria-label={`Call ${child.first}'s parent${again ? " again" : ""}`}><MessageCircle className="size-4" aria-hidden /> {again ? "Call again" : "Call parent"}</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Call {child.first}&apos;s parents?</DialogTitle>
          <DialogDescription>They get a WhatsApp asking them to come to the room. Tap the reason to send it.</DialogDescription>
        </DialogHeader>
        <FormError state={state} />
        <form action={action} className="grid gap-2">
          <input type="hidden" name="checkin" value={child.checkin} />
          {hall && (
            <label className="mb-1 flex min-h-11 items-center gap-3 rounded-xl bg-muted/60 px-4 py-2 text-sm text-ink">
              <input type="checkbox" name="hall" defaultChecked className="size-5 shrink-0 accent-[var(--brand)]" />
              <span>Show <span className="font-mono font-semibold">{child.code}</span> on the hall screen too</span>
            </label>
          )}
          {CALL_REASONS.map((r) => <Button key={r} type="submit" name="reason" value={r} disabled={pending} variant="outline" className="h-14 text-base">{CALL_LABEL[r]}</Button>)}
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MoveDialog({ child, others, wide }: { child: RoomChild; others: RoomCount[]; wide: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<ActionState, FormData>(move, {});
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="outline" className={cn("h-11", wide && "flex-1")} aria-label={`Move ${child.first} to another room`}><ArrowRightLeft className="size-4" aria-hidden /> Move</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move {child.first}</DialogTitle>
          <DialogDescription>For this service only. The other room&apos;s leader will see {child.first} on their list.</DialogDescription>
        </DialogHeader>
        <FormError state={state} />
        <form action={action} className="grid max-h-[50dvh] gap-2 overflow-y-auto p-1">
          <input type="hidden" name="checkin" value={child.checkin} />
          {others.map((r) => (
            <Button key={r.id} type="submit" name="room" value={r.id} disabled={pending} variant="outline" className="h-14 justify-between px-4 text-base">
              <span className="truncate">{r.name}</span>
              <span className={cn("text-sm font-normal tabular-nums", r.inside >= r.capacity ? "text-amber-800" : "text-muted-foreground")}>{r.inside} of {r.capacity}{r.inside >= r.capacity ? ", full" : ""}</span>
            </Button>
          ))}
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A child no room fits: their leader brings them in. */
export function BringHere({ checkin, room, first }: { checkin: string; room: string; first: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(move, {});
  return (
    <form action={action} className="shrink-0 text-right">
      <input type="hidden" name="checkin" value={checkin} /><input type="hidden" name="room" value={room} />
      <Button type="submit" variant="outline" disabled={pending} className="h-11" aria-label={`Bring ${first} into this room`}>Bring here</Button>
      {state.errors?._form && <p role="alert" className="mt-1 text-sm text-red-700">{state.errors._form}</p>}
    </form>
  );
}
