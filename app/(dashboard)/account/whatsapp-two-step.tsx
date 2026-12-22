"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmWhatsAppTwoStep, startWhatsAppTwoStep, turnOffWhatsAppTwoStep, type TwoStepState } from "./whatsapp-actions";

type State = TwoStepState & { on: boolean };

/** One state for the whole switch: each button says which step it is ("op"), and the answer replaces the state. */
async function step(prev: State, fd: FormData): Promise<State> {
  const op = fd.get("op");
  if (op === "off") { const r = await turnOffWhatsAppTwoStep({}, fd); return { ...r, on: r.step === "off" ? false : prev.on }; }
  if (op === "confirm") { const r = await confirmWhatsAppTwoStep({}, fd); return { ...r, tail: r.step === "code" ? prev.tail : undefined, on: r.step === "on" }; }
  const r = await startWhatsAppTwoStep({}, fd);
  return { ...r, on: false };
}

/** Two-step sign-in by WhatsApp code: after the password, a code to their WhatsApp. */
export function WhatsAppTwoStep({ on }: { on: boolean }) {
  const [state, act, pending] = useActionState<State, FormData>(step, { on });
  if (state.on) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink"><span className="font-medium">On.</span> <span className="text-muted-foreground">After your password, we send a code to your WhatsApp.</span></p>
        <form action={act}><input type="hidden" name="op" value="off" /><Button type="submit" variant="outline" disabled={pending}>{pending ? "Turning off…" : "Turn off"}</Button></form>
        {state.error && <p role="alert" className="basis-full rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{state.error}</p>}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Protects the school&apos;s money and records: after your password, TapIn sends a 6-digit code to your WhatsApp, and you can&apos;t get in without it.</p>
      {state.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{state.error}</p>}
      {state.step === "code" ? (
        <form action={act} className="flex flex-wrap items-end gap-2" noValidate>
          <input type="hidden" name="op" value="confirm" />
          <div className="space-y-2">
            <Label htmlFor="ts-code">Code sent to the number ending {state.tail}</Label>
            <Input id="ts-code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} className="h-10 w-40 tabular-nums" />
          </div>
          <Button type="submit" disabled={pending}>{pending ? "Checking…" : "Turn on"}</Button>
        </form>
      ) : (
        <form action={act}><input type="hidden" name="op" value="start" /><Button type="submit" variant="outline" disabled={pending}>{pending ? "Sending…" : "Turn on with a WhatsApp code"}</Button></form>
      )}
    </div>
  );
}
