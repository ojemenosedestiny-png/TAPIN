"use client";

import { useActionState, useState } from "react";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FormError, withSuccessToast, type ActionState } from "@/components/forms/field";
import { signInWithoutCard } from "@/app/(dashboard)/students/nocard-actions";

/** Forgot their card: sign the student in from here (marked "no card"), and the parents get the usual message. */
export function NoCardButton({ studentId, name }: { studentId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const result = await withSuccessToast(signInWithoutCard)(prev, fd);
    if (result.ok) setOpen(false);
    return result;
  }, {});
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="motion-press"><LogIn className="size-3.5" /> No card</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <form action={action} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Sign in {name} without a card?</DialogTitle>
            <DialogDescription>
              Only if {name.split(" ")[0]} is here in school. They&apos;re signed in now, marked &ldquo;no card&rdquo;, and their parents get the usual arrival message.
            </DialogDescription>
          </DialogHeader>
          <input type="hidden" name="student_id" value={studentId} />
          <FormError state={state} />
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in now"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
