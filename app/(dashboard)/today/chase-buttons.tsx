"use client";

import { useActionState, useState } from "react";
import { PhoneCall } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, withSuccessToast, type ActionState } from "@/components/forms/field";
import { clearMissingAlert, markChaseCalled } from "./actions";

const NOTES = ["Sick", "On the way", "Travelling", "No answer"];

/** The office called a parent who didn't answer the absence check: note what they heard. */
export function CalledButton({ id, child }: { id: string; child: string }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [state, action, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const result = await withSuccessToast(markChaseCalled)(prev, fd);
    if (result.ok) setOpen(false);
    return result;
  }, {});
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="motion-press shrink-0"><PhoneCall className="size-3.5" /> Called</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <form action={action} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Called about {child}</DialogTitle>
            <DialogDescription>What did the parent say? This shows on the class register. To excuse the day, use Excuse.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={state} />
          <div className="flex flex-wrap gap-2" role="group" aria-label="Common answers">
            {NOTES.map((n) => (
              <button key={n} type="button" onClick={() => setNote(n)}
                className={`motion-press rounded-full px-3 py-1.5 text-sm ring-1 ring-inset ${note === n ? "bg-brand-light text-brand-dark ring-brand/30" : "bg-card text-muted-foreground ring-border hover:text-ink"}`}>
                {n}
              </button>
            ))}
          </div>
          <Field name="note" label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} error={state.errors?.note} />
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "With me" / "Sick bay" for a child who is in school but hasn't tapped in class. */
export function MissingButtons({ id }: { id: string }) {
  const [state, action, pending] = useActionState(withSuccessToast(clearMissingAlert), {});
  return (
    <form action={action} className="flex shrink-0 flex-wrap gap-2">
      <input type="hidden" name="id" value={id} />
      <FormError state={state} />
      <Button type="submit" name="reason" value="with_me" variant="outline" size="sm" disabled={pending}>With me</Button>
      <Button type="submit" name="reason" value="sick_bay" variant="outline" size="sm" disabled={pending}>Sick bay</Button>
    </form>
  );
}
