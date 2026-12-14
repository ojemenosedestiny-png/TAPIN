"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormError, useActionFeedback } from "@/components/forms/field";
import { ROLE_LABEL, type IncidentRole } from "@/lib/safety";
import { closeIncidentAction, sendNotices } from "../../actions";

type Kid = { studentId: string; child: string; role: IncidentRole; noticeSentAt: string | null; preview: string };

/** Choose whose parents get the calm notice. Each family sees only their own child's name. */
export function NoticeForm({ id, kids }: { id: string; kids: Kid[] }) {
  const [state, act, pending] = useActionState(sendNotices, {});
  useActionFeedback(state);
  const waiting = kids.filter((k) => k.role !== "witness" && !k.noticeSentAt);
  if (!waiting.length) return <p className="text-sm text-muted-foreground">No notices waiting. Witnesses&apos; parents aren&apos;t sent one.</p>;
  return (
    <form action={act} onSubmit={(e) => { if (!confirm("Send the notice to these parents now on WhatsApp?")) e.preventDefault(); }} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      {waiting.map((k) => (
        <label key={k.studentId} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3">
          <input type="checkbox" name="student" value={k.studentId} className="mt-1 size-4" />
          <span>
            <span className="block text-sm font-medium text-ink">{k.child} <span className="font-normal text-muted-foreground">({ROLE_LABEL[k.role].toLowerCase()})</span></span>
            <span className="mt-1 block rounded-xl rounded-tl-sm bg-muted px-3 py-2 text-sm text-ink">{k.preview}</span>
          </span>
        </label>
      ))}
      <FormError state={state} />
      <Button type="submit" disabled={pending}>{pending ? "Sending…" : "Send to the chosen parents"}</Button>
    </form>
  );
}

export function CloseIncidentForm({ id }: { id: string }) {
  const [state, act, pending] = useActionState(closeIncidentAction, {});
  useActionFeedback(state);
  return (
    <form action={act} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      <Label htmlFor="outcome">What was found and done</Label>
      <textarea id="outcome" name="outcome" rows={4} maxLength={1000} className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm" />
      {state.errors?.outcome && <p className="text-sm text-red-700">{state.errors.outcome}</p>}
      <FormError state={state} />
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Close and record"}</Button>
    </form>
  );
}
