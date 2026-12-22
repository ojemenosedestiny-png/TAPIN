"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { studentSignOut } from "@/app/s/[slug]/student/actions";

const IDLE_MS = 3 * 60_000;
const noop = () => () => {};
const isLaptop = () => { try { return !!localStorage.getItem("tapin.student.laptop"); } catch { return false; } };

/** On a shared school laptop, a student who walks away is signed out after 3 minutes without use. */
export function LaptopTimeout() {
  const form = useRef<HTMLFormElement>(null);
  const shared = useSyncExternalStore(noop, isLaptop, () => false);
  useEffect(() => {
    if (!shared) return;
    let timer = setTimeout(() => form.current?.requestSubmit(), IDLE_MS);
    const reset = () => { clearTimeout(timer); timer = setTimeout(() => form.current?.requestSubmit(), IDLE_MS); };
    const events = ["pointerdown", "keydown", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => { clearTimeout(timer); events.forEach((e) => window.removeEventListener(e, reset)); };
  }, [shared]);
  return (
    <form ref={form} action={studentSignOut}>
      {shared && <p className="mt-3 text-center text-xs text-muted-foreground">This is a shared laptop: sign out when you finish. You&apos;ll be signed out after 3 minutes without use.</p>}
    </form>
  );
}
