"use client";

import { useActionState, useState } from "react";
import { Copy, MonitorUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { FormError, useActionFeedback } from "@/components/forms/field";
import { followupText, oneLine } from "@/lib/church-reports";
import { makeHallLink, saveFollowup } from "./church-actions";

const EXAMPLE = "We would love to see you and the children again on Sunday. Reply here if you have a question or a prayer request.";

export function FollowupForm({ church, enabled, message }: { church: string; enabled: boolean; message: string | null }) {
  const [state, action, pending] = useActionState(saveFollowup, {});
  const [words, setWords] = useState(message ?? EXAMPLE);
  const [on, setOn] = useState(enabled);
  useActionFeedback(state);
  const error = state.errors?.message;
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <label className="flex items-center gap-2 text-sm font-medium text-ink">
        <input type="checkbox" name="enabled" checked={on} onChange={(e) => setOn(e.target.checked)} className="size-4 accent-[var(--brand)]" /> Send first-time families a message on Monday
      </label>
      <div className="space-y-1.5">
        <Label htmlFor="followup-message">Your words</Label>
        <textarea id="followup-message" name="message" rows={3} maxLength={400} value={words} onChange={(e) => setWords(e.target.value)} aria-invalid={!!error} aria-describedby={error ? "followup-error" : undefined}
          className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-red-600" />
        {error && <p id="followup-error" className="text-sm text-red-700">{error}</p>}
      </div>
      <div className="rounded-lg bg-muted/60 p-4 text-sm">
        <p className="text-muted-foreground">What the parent reads</p>
        <p className="mt-1 break-words text-ink">{followupText(church, oneLine(words) || "…")}</p>
      </div>
      <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}

export function HallScreen({ link }: { link: string | null }) {
  const [state, action, pending] = useActionState(makeHallLink, {});
  useActionFeedback(state);
  if (!link) {
    return (
      <form action={action}>
        <FormError state={state} />
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Making the link…" : "Make the link"}</Button>
      </form>
    );
  }
  const copy = () => navigator.clipboard.writeText(link).then(() => toast.success("Link copied."), () => toast.error("Could not copy. Select the link instead."));
  return (
    <div className="space-y-4">
      <p className="select-all break-all rounded-lg bg-muted/60 px-4 py-3 font-mono text-sm text-ink">{link}</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline"><a href={link} target="_blank" rel="noreferrer"><MonitorUp className="size-4" aria-hidden /> Open the screen</a></Button>
        <Button type="button" variant="outline" onClick={copy}><Copy className="size-4" aria-hidden /> Copy link</Button>
        <ConfirmAction action={makeHallLink} fields={{}} title="Make a new link?" description="The screen using the old link stops working until you open the new one on it." confirmLabel="Make a new link" trigger={<Button variant="ghost">New link</Button>} />
      </div>
    </div>
  );
}
