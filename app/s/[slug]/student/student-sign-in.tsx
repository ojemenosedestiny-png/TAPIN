"use client";

import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CreditCard, IdCard, Lock } from "lucide-react";
import { PasswordInput } from "@/components/forms/password-input";
import { AuthSubmit, WithIcon } from "@/components/auth/auth-inputs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createTapDebouncer, normaliseUid } from "@/lib/nfc";
import { studentSignIn, type StudentSignInState } from "./actions";

/** A school laptop keeps its device key here (Devices → Register → School laptop). */
const LAPTOP_KEY = "tapin.student.laptop";
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const readLaptop = () => { try { return localStorage.getItem(LAPTOP_KEY); } catch { return null; } };
function writeLaptop(v: string | null) {
  try { if (v) localStorage.setItem(LAPTOP_KEY, v); else localStorage.removeItem(LAPTOP_KEY); } catch { /* storage blocked */ }
  listeners.forEach((l) => l());
}

const alertBox = "rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800";

export function StudentSignIn({ setup }: { setup: boolean }) {
  const laptop = useSyncExternalStore(subscribe, readLaptop, () => null);
  const [password, setPassword] = useState(false);
  if (setup && !laptop) return <LaptopSetup />;
  if (laptop && !password) return <CardSignIn token={laptop} onPassword={() => setPassword(true)} />;
  return <PasswordForm onCard={laptop ? () => setPassword(false) : undefined} />;
}

function PasswordForm({ onCard }: { onCard?: () => void }) {
  const [state, action, pending] = useActionState<StudentSignInState, FormData>(studentSignIn, {});
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error && <p role="alert" className={alertBox}>{state.error}</p>}
      <div className="space-y-2">
        <Label htmlFor="admission_no">Admission number</Label>
        <WithIcon icon={IdCard}><Input id="admission_no" name="admission_no" autoComplete="username" autoCapitalize="characters" spellCheck={false} placeholder="e.g. NWE/2027/0014" className="soft-input" required /></WithIcon>
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <WithIcon icon={Lock}><PasswordInput id="password" name="password" autoComplete="current-password" className="soft-input" required /></WithIcon>
      </div>
      <AuthSubmit pending={pending} pendingText="Signing in…">Sign in</AuthSubmit>
      <p className="text-center text-sm text-muted-foreground">Forgot your password? Ask your teacher.</p>
      {onCard && <button type="button" onClick={onCard} className="block w-full text-center text-sm text-muted-foreground hover:text-ink hover:underline">Tap my card instead</button>}
    </form>
  );
}

/** The USB reader types the card number and presses Enter; this box keeps the focus so every tap lands here. */
function CardSignIn({ token, onPassword }: { token: string; onPassword: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const debounce = useRef(createTapDebouncer(3000));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const keep = () => input.current?.focus();
    keep();
    const t = setInterval(() => { if (document.activeElement === document.body) keep(); }, 1000);
    return () => clearInterval(t);
  }, []);

  const tap = async (raw: string) => {
    const uid = normaliseUid(raw);
    if (!uid) { setError("That card couldn't be read. Tap it again."); return; }
    if (!debounce.current(uid)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/student-login", { method: "POST", cache: "no-store", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ uid }) });
      const body = await res.json().catch(() => ({}));
      if (res.ok) { window.location.assign(body.to ?? "/my-day"); return; }
      if (res.status === 401 || (res.status === 403 && /laptop|revoked|device/i.test(body.error ?? ""))) writeLaptop(null);
      setError(body.error ?? "Couldn't sign you in. Ask your teacher.");
    } catch {
      setError("No connection. Check the internet and tap again.");
    }
    setBusy(false);
  };

  return (
    <div className="space-y-6 text-center">
      <div aria-hidden className="mx-auto flex size-24 items-center justify-center rounded-3xl bg-brand/10 text-brand"><CreditCard className="size-12" /></div>
      <div>
        <p className="text-2xl font-semibold text-ink">{busy ? "Signing you in…" : "Tap your card"}</p>
        <p className="mt-1 text-sm text-muted-foreground">Hold your school card on the reader.</p>
      </div>
      {error && <p role="alert" className={alertBox}>{error}</p>}
      <form onSubmit={(e) => { e.preventDefault(); const v = input.current?.value ?? ""; if (input.current) input.current.value = ""; void tap(v); }}>
        <label htmlFor="card" className="sr-only">Card number</label>
        <input ref={input} id="card" autoComplete="off" spellCheck={false} disabled={busy} onBlur={() => setTimeout(() => input.current?.focus(), 50)}
          className="absolute h-px w-px opacity-0" />
      </form>
      <button type="button" onClick={onPassword} className="text-sm text-muted-foreground hover:text-ink hover:underline">Use my password instead</button>
    </div>
  );
}

/** Once per laptop: paste the device key from Devices. */
function LaptopSetup() {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const t = value.trim();
    try {
      const res = await fetch("/api/student-login", { cache: "no-store", headers: { Authorization: `Bearer ${t}` } });
      if (res.ok) { writeLaptop(t); window.history.replaceState(null, "", "/student"); return; }
      setError((await res.json().catch(() => ({}))).error ?? "That key didn't work.");
    } catch {
      setError("No connection. Check the internet and try again.");
    }
    setBusy(false);
  };
  return (
    <form onSubmit={save} className="space-y-5" noValidate>
      <div>
        <p className="font-semibold text-ink">Set up this laptop for card sign-in</p>
        <p className="mt-1 text-sm text-muted-foreground">In TapIn, go to <strong>Devices → Register device</strong>, choose <strong>School laptop</strong>, then paste the device key here. You only do this once.</p>
      </div>
      {error && <p role="alert" className={alertBox}>{error}</p>}
      <div className="space-y-2">
        <Label htmlFor="key">Device key</Label>
        <Input id="key" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" spellCheck={false} className="h-11 font-mono" required />
      </div>
      <Button type="submit" className="h-11 w-full" disabled={busy || value.trim().length < 20}>{busy ? "Checking…" : "Save"}</Button>
    </form>
  );
}
