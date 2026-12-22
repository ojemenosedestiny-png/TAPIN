"use client";

import { useActionState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FormError } from "@/components/forms/field";
import { sendInviteCode, setChildPassword, verifyInviteCode, type FamilyState } from "./actions";

/** A parent's link: one WhatsApp code to the number the school has, then they're in. */
export function ParentWelcomeForm({ token, phone }: { token: string; phone: string }) {
  const [sent, send, sending] = useActionState<FamilyState, FormData>(sendInviteCode, {});
  const [checked, verify, verifying] = useActionState<FamilyState, FormData>(verifyInviteCode, {});
  const onCode = sent.step === "code" || checked.step === "code";
  if (!onCode) {
    return (
      <form action={send} className="space-y-5" noValidate>
        <p className="text-sm text-muted-foreground">We will send a 6-digit code by WhatsApp to <span className="font-medium tabular-nums text-ink">{phone}</span>. It shows this number is yours.</p>
        <FormError state={sent} />
        <input type="hidden" name="token" value={token} />
        <Button type="submit" className="motion-press h-11 w-full" disabled={sending}>{sending ? "Sending…" : "Send my code"}</Button>
      </form>
    );
  }
  return (
    <div className="space-y-5">
      <form action={verify} className="space-y-5" noValidate>
        <p className="text-sm text-muted-foreground">Enter the code we sent on WhatsApp to <span className="font-medium tabular-nums text-ink">{phone}</span>.</p>
        <FormError state={checked} />
        <input type="hidden" name="token" value={token} />
        <Field name="code" label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} error={checked.errors?.code} required />
        <Button type="submit" className="motion-press h-11 w-full" disabled={verifying}>{verifying ? "Checking…" : "Sign in"}</Button>
      </form>
      <form action={send}>
        <input type="hidden" name="token" value={token} />
        <Button type="submit" variant="ghost" className="w-full" disabled={sending}>{sending ? "Sending…" : "Send a new code"}</Button>
      </form>
    </div>
  );
}

/** A student's link, opened by a parent: choose the child's password together. */
export function StudentWelcomeForm({ token, childFirst, admissionNo, signInAt }: { token: string; childFirst: string; admissionNo: string; signInAt: string }) {
  const [state, action, pending] = useActionState<FamilyState, FormData>(setChildPassword, {});
  if (state.step === "done") {
    return (
      <div className="space-y-3 text-sm">
        <p className="flex items-center gap-2 font-medium text-ink"><CheckCircle2 className="size-5 text-success" aria-hidden />{childFirst}&apos;s password is saved.</p>
        <p className="text-muted-foreground">To sign in, {childFirst} goes to <span className="font-medium text-ink">{signInAt}</span> and enters admission number <span className="font-medium tabular-nums text-ink">{admissionNo}</span> and this password.</p>
      </div>
    );
  }
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-5" noValidate>
      <p className="text-sm text-muted-foreground">{childFirst} will sign in with admission number <span className="font-medium tabular-nums text-ink">{admissionNo}</span> and the password you choose here.</p>
      <FormError state={state} />
      <input type="hidden" name="token" value={token} />
      <input type="text" name="username" autoComplete="username" value={admissionNo} readOnly hidden />
      <Field name="password" label={`${childFirst}'s password`} type="password" autoComplete="new-password" error={e.password} hint="At least 6 characters. Choose something they can remember." required />
      <Field name="confirm" label="Type it again" type="password" autoComplete="new-password" error={e.confirm} required />
      <Button type="submit" className="motion-press h-11 w-full" disabled={pending}>{pending ? "Saving…" : "Save password"}</Button>
    </form>
  );
}
