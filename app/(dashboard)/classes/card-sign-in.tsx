"use client";

import { useActionState } from "react";
import { toast } from "sonner";
import type { ActionState } from "@/components/forms/field";
import { setCardSignIn } from "./actions";

/** On/off for one class: its students sign in on the school laptop by tapping their card. */
export function CardSignInToggle({ classId, name, on }: { classId: string; name: string; on: boolean }) {
  const [, action, pending] = useActionState<ActionState, FormData>(async (prev, fd) => {
    const r = await setCardSignIn(prev, fd);
    if (r.ok) toast.success(r.ok); else if (r.errors?._form) toast.error(r.errors._form);
    return r;
  }, {});
  return (
    <form action={action}>
      <input type="hidden" name="id" value={classId} />
      <input type="hidden" name="on" value={on ? "0" : "1"} />
      <button type="submit" role="switch" aria-checked={on} aria-label={`Card sign-in for ${name}`} disabled={pending}
        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-60 ${on ? "bg-brand" : "bg-muted-foreground/30"}`}>
        <span className={`inline-block size-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
      </button>
    </form>
  );
}
