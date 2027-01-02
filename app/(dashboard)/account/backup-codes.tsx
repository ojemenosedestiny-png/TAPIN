"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { makeNewBackupCodes, type BackupState } from "./backup-actions";

/** Backup sign-in codes: for when the WhatsApp code can't arrive. Shown once, right after they're made. */
export function BackupCodes({ left, total }: { left: number; total: number }) {
  const [state, act, pending] = useActionState<BackupState, FormData>(makeNewBackupCodes, {});
  const [copied, setCopied] = useState(false);
  const codes = state.codes;

  if (codes) {
    const text = `TapIn backup sign-in codes. Each works once.\n\n${codes.join("\n")}`;
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <strong>Save these now.</strong> You won&apos;t see them again. Print them or write them down, and keep them somewhere safe, away from your phone.
        </p>
        <ol className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-xl border bg-white p-4 font-mono text-base tabular-nums text-ink sm:grid-cols-5 print:grid-cols-2">
          {codes.map((c) => <li key={c}>{c}</li>)}
        </ol>
        <div className="flex flex-wrap gap-2 print:hidden">
          <Button type="button" variant="outline" onClick={() => window.print()}>Print</Button>
          <Button type="button" variant="outline" onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false))}>{copied ? "Copied" : "Copy"}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        If the WhatsApp code doesn&apos;t arrive (no network, or WhatsApp is down), sign in with one of these instead. Each code works once.
      </p>
      {state.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{state.error}</p>}
      {total > 0 && (
        <p className={left <= 2 ? "text-sm font-medium text-amber-800" : "text-sm text-ink"}>
          {left} of {total} codes left.{left <= 2 ? " Make a new set soon." : ""}
        </p>
      )}
      <form action={act} onSubmit={(e) => { if (total > 0 && !confirm("Make a new set? Your old backup codes will stop working.")) e.preventDefault(); }}>
        <Button type="submit" variant={total > 0 && left > 2 ? "outline" : "default"} disabled={pending}>{pending ? "Making…" : total > 0 ? "Make a new set" : "Make 10 backup codes"}</Button>
      </form>
    </div>
  );
}
