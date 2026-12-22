"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setMyPassword } from "./actions";

/** Optional: a password so the parent can sign in without waiting for a code. */
export function ParentPassword({ hasPassword }: { hasPassword: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(setMyPassword, {});
  if (state.ok) return <p role="status" className="text-sm text-ink">{state.ok}</p>;
  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{hasPassword ? "You can sign in with your number and password, or with a code." : "Sign in with your number and a password instead of waiting for a code."}</p>
        <Button variant="outline" onClick={() => setOpen(true)}>{hasPassword ? "Change password" : "Set a password"}</Button>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-4" noValidate>
      {state.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{state.error}</p>}
      <div className="space-y-2">
        <Label htmlFor="new-password">New password</Label>
        <Input id="new-password" name="password" type="password" autoComplete="new-password" className="h-11 text-base" required />
        <p className="text-xs text-muted-foreground">At least 8 characters.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirm-password">Type it again</Label>
        <Input id="confirm-password" name="confirm" type="password" autoComplete="new-password" className="h-11 text-base" required />
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save password"}</Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
