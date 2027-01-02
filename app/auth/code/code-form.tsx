"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cancelSignInCode, resendSignInCode, verifyBackupCode, verifySignInCode, type CodeState } from "./actions";

export function CodeForm({ tail }: { tail: string | null }) {
  const [state, verify, checking] = useActionState<CodeState, FormData>(verifySignInCode, {});
  const [sent, resend, sending] = useActionState<CodeState, FormData>(resendSignInCode, {});
  const [backupState, submitBackup, usingBackup] = useActionState<CodeState, FormData>(verifyBackupCode, {});
  const [backup, setBackup] = useState(false);
  const error = state.error ?? sent.error;

  if (backup) {
    return (
      <div className="space-y-4">
        <form action={submitBackup} className="space-y-5" noValidate>
          {backupState.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{backupState.error}</p>}
          <div className="space-y-2">
            <Label htmlFor="backup">Backup code</Label>
            <Input id="backup" name="backup" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} autoFocus placeholder="XXXX-XXXX" className="h-12 text-center text-2xl uppercase tracking-[0.2em]" />
            <p className="text-xs text-muted-foreground">One of the 10 codes you printed or saved from your Account page. Each works once.</p>
          </div>
          <Button type="submit" className="motion-press h-11 w-full" disabled={usingBackup}>{usingBackup ? "Checking…" : "Sign in"}</Button>
        </form>
        <div className="flex justify-between text-sm">
          <button type="button" onClick={() => setBackup(false)} className="text-muted-foreground hover:text-ink hover:underline">Use the WhatsApp code</button>
          <form action={cancelSignInCode}><button type="submit" className="text-muted-foreground hover:text-ink hover:underline">Cancel</button></form>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <form action={verify} className="space-y-5" noValidate>
        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p>}
        {sent.info && !error && <p role="status" className="rounded-xl bg-brand-light/60 px-4 py-3 text-sm text-brand-dark">{sent.info}</p>}
        <div className="space-y-2">
          <Label htmlFor="code">Code sent by WhatsApp{tail ? ` to the number ending ${tail}` : ""}</Label>
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus className="h-12 text-center text-2xl tracking-[0.3em] tabular-nums" />
        </div>
        <Button type="submit" className="motion-press h-11 w-full" disabled={checking}>{checking ? "Checking…" : "Sign in"}</Button>
      </form>
      <div className="flex justify-between text-sm">
        <form action={resend}><button type="submit" disabled={sending} className="text-muted-foreground hover:text-ink hover:underline">{sending ? "Sending…" : "Send a new code"}</button></form>
        <form action={cancelSignInCode}><button type="submit" className="text-muted-foreground hover:text-ink hover:underline">Cancel</button></form>
      </div>
      <p className="border-t pt-4 text-center text-sm text-muted-foreground">
        Code not arriving? <button type="button" onClick={() => setBackup(true)} className="font-medium text-brand-dark hover:underline">Use a backup code</button>
      </p>
    </div>
  );
}
