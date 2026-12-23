"use client";

import { useActionState, useState } from "react";
import { Lock, Smartphone } from "lucide-react";
import { PasswordInput } from "@/components/forms/password-input";
import { AuthSubmit, WithIcon } from "@/components/auth/auth-inputs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatNgPhone } from "@/lib/phone";
import { requestCode, signInWithPassword, verifyCode, type ParentLoginState } from "./actions";

export function ParentLoginForm() {
  const [phoneState, askCode, sending] = useActionState<ParentLoginState, FormData>(requestCode, { step: "phone" });
  const [codeState, check, checking] = useActionState<ParentLoginState, FormData>(verifyCode, { step: "code" });
  const onCodeStep = phoneState.step === "code" && codeState.step !== "phone";
  const phone = phoneState.phone;
  const [usePassword, setUsePassword] = useState(false);
  const [pwState, signIn, signingIn] = useActionState<ParentLoginState, FormData>(signInWithPassword, { step: "phone" });

  if (usePassword) {
    return (
      <div className="space-y-4">
        <form action={signIn} className="space-y-5" noValidate>
          {pwState.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{pwState.error}</p>}
          <div className="space-y-2">
            <Label htmlFor="phone">Your mobile number</Label>
            <WithIcon icon={Smartphone}><Input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="username" placeholder="0803 123 4567" className="soft-input" required /></WithIcon>
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <WithIcon icon={Lock}><PasswordInput id="password" name="password" autoComplete="current-password" className="soft-input" required /></WithIcon>
          </div>
          <AuthSubmit pending={signingIn} pendingText="Signing in…">Sign in</AuthSubmit>
        </form>
        <button type="button" onClick={() => setUsePassword(false)} className="block w-full text-center text-sm font-medium text-royal hover:underline">Get a code by WhatsApp instead</button>
      </div>
    );
  }

  if (!onCodeStep) {
    return (
      <form action={askCode} className="space-y-5" noValidate>
        {(phoneState.error || codeState.error) && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{phoneState.error ?? codeState.error}</p>}
        <div className="space-y-2">
          <Label htmlFor="phone">Your mobile number</Label>
          <WithIcon icon={Smartphone}><Input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" className="soft-input" required /></WithIcon>
          <p className="text-xs text-muted-foreground">The number your child&apos;s school has on file for you.</p>
        </div>
        <AuthSubmit pending={sending} pendingText="Sending…">Send me a code</AuthSubmit>
        <button type="button" onClick={() => setUsePassword(true)} className="block w-full text-center text-sm font-medium text-royal hover:underline">I have a password</button>
      </form>
    );
  }

  return (
    <div className="space-y-4">
      <form action={check} className="space-y-5" noValidate>
        <p role="status" className="rounded-xl bg-brand-light/60 px-4 py-3 text-sm text-brand-dark">{phoneState.info}</p>
        {codeState.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{codeState.error}</p>}
        <input type="hidden" name="phone" value={phone} />
        <div className="space-y-2">
          <Label htmlFor="code">Code sent to {phone ? formatNgPhone(phone) : "your phone"}</Label>
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus
            className="soft-input h-14 text-center text-2xl tracking-[0.3em] tabular-nums" />
        </div>
        <AuthSubmit pending={checking} pendingText="Checking…">Sign in</AuthSubmit>
      </form>
      <form action={askCode} className="text-center">
        <input type="hidden" name="phone" value={phone} />
        <button type="submit" className="text-sm text-muted-foreground hover:text-ink hover:underline">Send a new code</button>
      </form>
    </div>
  );
}
