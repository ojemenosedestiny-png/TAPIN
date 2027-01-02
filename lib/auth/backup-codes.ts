/**
 * Backup sign-in codes (server only): ten one-time codes for people with two-step sign-in by WhatsApp, for when the
 * WhatsApp code can't arrive. Shown once; stored only as a salted scrypt hash. A wrong backup code counts against the
 * same 5 tries as a wrong WhatsApp code.
 */
import { randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_CODE_TRIES } from "@/lib/auth/whatsapp-code";

type Db = SupabaseClient;

export const BACKUP_CODE_COUNT = 10;
/** No 0/O, 1/I/L: easy to read off paper. 31 letters and digits, 8 of them: about 40 bits per code. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A new code such as K7QM-3XRA. */
export function newBackupCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(0, ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** What they typed, in the stored form (capitals, no spaces or dashes), or null if it can't be a code. */
export function normaliseBackupCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "");
  return s.length === 8 && [...s].every((c) => ALPHABET.includes(c)) ? s : null;
}

function hashBackupCode(code: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(code, salt, 32, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key.toString("hex"))));
  });
}

/** Makes a new set of codes (the old set stops working) and returns them, to show once. */
export async function makeBackupCodes(db: Db, userId: string): Promise<string[] | null> {
  const codes = Array.from({ length: BACKUP_CODE_COUNT }, newBackupCode);
  const rows = await Promise.all(codes.map(async (c) => {
    const salt = randomBytes(16).toString("hex");
    return { user_id: userId, salt, code_hash: await hashBackupCode(c.replace("-", ""), salt) };
  }));
  const { error: delErr } = await db.from("sign_in_backup_codes").delete().eq("user_id", userId);
  if (delErr) return null;
  const { error } = await db.from("sign_in_backup_codes").insert(rows);
  return error ? null : codes;
}

/** How many unused codes they have, and when one was last used. */
export async function backupCodeStatus(db: Db, userId: string): Promise<{ left: number; total: number; lastUsed: string | null } | null> {
  const { data, error } = await db.from("sign_in_backup_codes").select("used_at").eq("user_id", userId);
  if (error) return null; // before the update
  const used = (data ?? []).map((r) => r.used_at as string | null).filter((u): u is string => !!u).sort();
  return { left: (data ?? []).length - used.length, total: (data ?? []).length, lastUsed: used.at(-1) ?? null };
}

export type BackupResult = "ok" | "wrong" | "expired";

/**
 * Uses a backup code for a waiting sign-in. Right: that code is used up and the WhatsApp code too.
 * Wrong: one try fewer on the waiting sign-in (after 5, start again).
 */
export async function redeemBackupCode(db: Db, userId: string, input: string): Promise<BackupResult> {
  const { data: pending } = await db.from("sign_in_codes").select("attempts, expires_at, purpose").eq("user_id", userId).maybeSingle();
  if (!pending || pending.purpose !== "sign_in" || Date.parse(pending.expires_at) < Date.now() || pending.attempts >= MAX_CODE_TRIES) return "expired";
  const wrong = async (): Promise<BackupResult> => {
    await db.from("sign_in_codes").update({ attempts: pending.attempts + 1 }).eq("user_id", userId);
    return pending.attempts + 1 >= MAX_CODE_TRIES ? "expired" : "wrong";
  };
  const code = normaliseBackupCode(input);
  if (!code) return wrong();
  const { data: rows } = await db.from("sign_in_backup_codes").select("id, salt, code_hash").eq("user_id", userId).is("used_at", null).limit(BACKUP_CODE_COUNT);
  const list = (rows ?? []) as { id: number; salt: string; code_hash: string }[];
  // Each code has its own salt, so each is hashed: all at once (about a third of a second for ten).
  const hashes = await Promise.all(list.map((r) => hashBackupCode(code, r.salt)));
  for (const [i, r] of list.entries()) {
    const h = Buffer.from(hashes[i], "hex");
    const stored = Buffer.from(r.code_hash, "hex");
    if (h.length !== stored.length || !timingSafeEqual(h, stored)) continue;
    // Use it up (two tries at once: only one gets through), then close the waiting sign-in's WhatsApp code.
    const { data: used } = await db.from("sign_in_backup_codes").update({ used_at: new Date().toISOString() }).eq("id", r.id).is("used_at", null).select("id");
    if (!used?.length) return "expired";
    await db.from("sign_in_codes").delete().eq("user_id", userId);
    return "ok";
  }
  return wrong();
}
