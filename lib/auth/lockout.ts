/**
 * Five wrong passwords on one account lock it for 15 minutes, wherever they come from (server only).
 * The database knows each account only by a fingerprint. If the database can't be asked, sign-in carries on:
 * the limits per page and per address, and Supabase's own, still hold.
 */
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";

export const LOCK_MINUTES = 15;
export const MAX_WRONG = 5;

/** "staff:a@b.co", "parent:+234…", "student:<school>:<admission>" → a fingerprint. */
export function lockKey(kind: "staff" | "parent" | "student", who: string): string {
  return createHash("sha256").update(`tapin-lock:${kind}:${who.trim().toLowerCase()}`).digest("hex");
}

// Capped at 15: this server's clock and the database's can differ by a few seconds.
const minutesLeft = (until: string | null | undefined) =>
  until ? Math.min(LOCK_MINUTES, Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / 60_000))) : null;

/** Minutes until the lock ends, or null if not locked. */
export async function lockedFor(key: string): Promise<number | null> {
  const { data, error } = await createAdminClient().rpc("sign_in_locked", { p_key: key });
  return error ? null : minutesLeft(data as string | null);
}

/** A wrong password. Returns the minutes locked if this one locked the account. */
export async function wrongPassword(key: string): Promise<number | null> {
  const { data, error } = await createAdminClient().rpc("sign_in_failed", { p_key: key, p_max: MAX_WRONG, p_lock_seconds: LOCK_MINUTES * 60 });
  return error ? null : minutesLeft(data as string | null);
}

export async function rightPassword(key: string): Promise<void> {
  await createAdminClient().rpc("sign_in_succeeded", { p_key: key });
}

export const lockedText = (minutes: number) =>
  `Too many wrong passwords, so this account is locked for ${minutes} minute${minutes === 1 ? "" : "s"}. Try again then.`;
