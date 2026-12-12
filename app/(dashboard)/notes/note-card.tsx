"use client";

import { useActionState, useState } from "react";
import { Mic, Type } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormError, useActionFeedback } from "@/components/forms/field";
import { parentText } from "@/lib/teacher-notes";
import { approveNote, rejectNote } from "./actions";

export type PendingNote = {
  id: string; child: string; first: string; className: string | null; teacher: string; source: "voice" | "text";
  transcript: string; draft: string; when: string; parents: number;
};

/** One note waiting for approval: what the teacher said, the editable draft, and what the parent will read. */
export function NoteCard({ note, school }: { note: PendingNote; school: string }) {
  const [message, setMessage] = useState(note.draft);
  const [declining, setDeclining] = useState(false);
  const [sendState, send, sending] = useActionState(approveNote, {});
  const [declineState, decline, declinePending] = useActionState(rejectNote, {});
  useActionFeedback(sendState);
  useActionFeedback(declineState);
  const Icon = note.source === "voice" ? Mic : Type;

  return (
    <article className="surface rounded-xl p-5 shadow-sm" aria-labelledby={`note-${note.id}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`note-${note.id}`} className="font-semibold text-ink">
          {note.child}{note.className ? <span className="font-normal text-muted-foreground"> · {note.className}</span> : null}
        </h2>
        <p className="text-xs tabular-nums text-muted-foreground">From {note.teacher} · {note.when}</p>
      </header>

      <details className="mt-3 rounded-lg bg-muted/60 px-3 py-2 text-sm">
        <summary className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
          <Icon className="size-3.5" aria-hidden /> What the teacher {note.source === "voice" ? "said" : "wrote"}
        </summary>
        <p className="mt-2 whitespace-pre-wrap text-ink">{note.transcript}</p>
      </details>

      <form action={send} className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <input type="hidden" name="id" value={note.id} />
        <div className="space-y-1.5">
          <Label htmlFor={`msg-${note.id}`}>Message to the parents</Label>
          <textarea id={`msg-${note.id}`} name="message" rows={5} value={message} maxLength={600} onChange={(e) => setMessage(e.target.value)}
            aria-invalid={!!sendState.errors?.message}
            className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
          {sendState.errors?.message && <p className="text-sm text-red-700">{sendState.errors.message}</p>}
          <p className="text-xs text-muted-foreground">Drafted by TapIn from the teacher&apos;s note. Check it says only what the teacher meant.</p>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-ink">The parents will read</p>
          <div className="rounded-2xl rounded-tl-sm bg-muted px-4 py-3 text-sm text-ink">{parentText({ school, teacher: note.teacher, first: note.first, message: message.replace(/\s+/g, " ").trim() })}</div>
          <p className="mt-1.5 text-xs text-muted-foreground">{note.parents ? `Goes to ${note.parents} parent${note.parents === 1 ? "" : "s"}.` : "No parent number on file for this child."}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 lg:col-span-2">
          <FormError state={sendState} />
          {!declining && <Button type="button" variant="outline" onClick={() => setDeclining(true)}>Don&apos;t send</Button>}
          <Button type="submit" disabled={sending || !note.parents}>{sending ? "Sending…" : "Approve and send"}</Button>
        </div>
      </form>

      {declining && (
        <form action={decline} className="mt-3 flex flex-wrap items-end gap-2 border-t border-border pt-3">
          <input type="hidden" name="id" value={note.id} />
          <div className="min-w-0 flex-1 basis-64 space-y-1.5">
            <Label htmlFor={`why-${note.id}`}>Reason for the teacher (optional)</Label>
            <input id={`why-${note.id}`} name="reason" maxLength={200} placeholder="e.g. Let's discuss this at the PTA meeting"
              className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
          </div>
          <FormError state={declineState} />
          <Button type="button" variant="ghost" onClick={() => setDeclining(false)}>Cancel</Button>
          <Button type="submit" variant="destructive" disabled={declinePending}>{declinePending ? "Declining…" : "Decline note"}</Button>
        </form>
      )}
    </article>
  );
}
