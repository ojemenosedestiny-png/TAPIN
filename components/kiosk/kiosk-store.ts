"use client";

/** Tiny localStorage-backed values for the kiosk, readable with useSyncExternalStore. */
const TOKEN_KEY = "tapin.kiosk.token";
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function subscribeToken(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => e.key === TOKEN_KEY && cb();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

const KIND_KEY = "tapin.kiosk.kind";
/** "church" shows the children's check-in desk instead of the gate. Remembered, so an offline start is right too. */
export function readKind(): string | null {
  try {
    return localStorage.getItem(KIND_KEY);
  } catch {
    return null;
  }
}
export function writeKind(kind: string | null | undefined) {
  try {
    if ((kind ?? null) === localStorage.getItem(KIND_KEY)) return;
    if (kind) localStorage.setItem(KIND_KEY, kind);
    else localStorage.removeItem(KIND_KEY);
  } catch {
    return; // storage blocked: the next check-in with the server says it again
  }
  emit();
}

export function writeToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // storage blocked: the kiosk will ask for the token again after a reload
  }
  emit();
}

/** Ticks once a second (for the idle clock). */
export function subscribeClock(cb: () => void) {
  const t = setInterval(cb, 1000);
  return () => clearInterval(t);
}
export const clockSnapshot = () => Math.floor(Date.now() / 1000);
