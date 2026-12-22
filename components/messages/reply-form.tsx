"use client";

import { useActionState, useRef } from "react";
import { SendHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormError, useActionFeedback, type ActionState } from "@/components/forms/field";

/** A reply box for a conversation; the server action decides who may send. */
export function ReplyForm({ action, threadId, placeholder = "Write a reply…" }: { action: (prev: ActionState, fd: FormData) => Promise<ActionState>; threadId: string; placeholder?: string }) {
  const [state, send, pending] = useActionState<ActionState, FormData>(action, {});
  const form = useRef<HTMLFormElement>(null);
  useActionFeedback(state, () => form.current?.reset());
  return (
    <form ref={form} action={send} className="space-y-2">
      <FormError state={state} />
      <input type="hidden" name="threadId" value={threadId} />
      <label htmlFor="reply" className="sr-only">Reply</label>
      <textarea id="reply" name="body" rows={3} maxLength={2000} required placeholder={placeholder}
        className="w-full rounded-xl border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
      {state.errors?.body && <p className="text-sm text-red-700">{state.errors.body}</p>}
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}><SendHorizontal className="size-4" aria-hidden /> {pending ? "Sending…" : "Send"}</Button>
      </div>
    </form>
  );
}
