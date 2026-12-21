"use client";

import { useActionState, useState } from "react";
import { PauseCircle, PlayCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { setSchoolStatus, type FormState } from "./actions";

const STOPS = {
  school: "Dashboards, the parent portal, wallet, fees, lessons and Moments.",
  church: "The dashboard, reports and follow-up messages.",
  organisation: "The dashboard, reports and staff breaks.",
};
const STAYS = {
  school: "Gate taps and arrival messages, safe pickup, help requests and the emergency roll call.",
  church: "Check-in, collecting children, calling a parent and the emergency roll call.",
  organisation: "Taps at the door and the emergency roll call.",
};

/** Suspend a school, or bring it back. */
export function StatusDialog({ school, suspended }: { school: { id: string; name: string; kind: string }; suspended: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<FormState, FormData>(setSchoolStatus, {});
  useActionFeedback(state, () => setOpen(false));
  const kind = school.kind === "church" || school.kind === "organisation" ? school.kind : "school";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {suspended
          ? <Button size="sm"><PlayCircle className="size-4" aria-hidden /> Reactivate</Button>
          : <Button size="sm" variant="outline"><PauseCircle className="size-4" aria-hidden /> Suspend</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{suspended ? "Reactivate" : "Suspend"} {school.name}?</DialogTitle>
            <DialogDescription>{suspended ? "Everything they had comes back at once, with all their records." : "It takes effect at once. Nothing is deleted, and you can reactivate at any time."}</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={school.id} />
          <input type="hidden" name="status" value={suspended ? "active" : "suspended"} />
          <FormError state={state} />
          {!suspended && (
            <dl className="space-y-3 rounded-lg border border-border px-4 py-3 text-sm">
              <div><dt className="font-medium text-ink">Stops</dt><dd className="mt-0.5 text-muted-foreground">{STOPS[kind]}</dd></div>
              <div><dt className="font-medium text-ink">Keeps working</dt><dd className="mt-0.5 text-muted-foreground">{STAYS[kind]}</dd></div>
            </dl>
          )}
          <Field id="status-reason" name="reason" label="Reason (optional)" maxLength={200} hint="Kept in the history. Their admins can also see it in their activity log." />
          <DialogFooter><Button type="submit" variant={suspended ? "default" : "destructive"} disabled={pending}>{pending ? "Saving…" : suspended ? "Reactivate" : "Suspend"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
