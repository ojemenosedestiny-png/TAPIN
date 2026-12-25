/**
 * Two-step sign-in by WhatsApp code (server only), offered to the Director and the accountant.
 * The password alone makes no session: the browser that typed it holds a one-time pending key (httpOnly cookie), and
 * the session is made only when the code is right. Codes use the existing sign-in code template, last 10 minutes and
 * allow 5 tries. Only fingerprints of codes and keys are stored.
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normaliseNgPhone } from "@/lib/phone";
import { messagingApi, sendWhatsAppTemplate, whatsappTemplateFor } from "@/lib/termii";

type Db = SupabaseClient;

export const CODE_MINUTES = 10;
export const MAX_CODE_TRIES = 5;
export const PENDING_COOKIE = "tapin_two_step";
export const PENDING_OPTIONS = { path: "/", httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", maxAge: CODE_MINUTES * 60 };

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const codeHash = (userId: string, code: string) => hash(`tapin-code:${userId}:${code}`);
export const pendingHash = (key: string) => hash(`tapin-pending:${key}`);

/** Roles that may turn it on. */
export const TWO_STEP_ROLES = ["director", "accountant"] as const;

/** Whether WhatsApp codes can be sent at all (the sign-in code template is set up). */
export function codesReady(): boolean {
  return !!messagingApi() && !!whatsappTemplateFor("otp");
}

/** The WhatsApp number on the person's staff record, or the one their personal link went to. */
export async function staffPhone(db: Db, userId: string): Promise<string | null> {
  const { data: u } = await db.from("users").select("staff_id").eq("id", userId).maybeSingle();
  if (u?.staff_id) {
    const { data: s } = await db.from("staff").select("phone").eq("id", u.staff_id).maybeSingle();
    const p = normaliseNgPhone(String(s?.phone ?? ""));
    if (p) return p;
  }
  const { data: inv } = await db.from("login_invites").select("phone").eq("user_id", userId).not("phone", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return normaliseNgPhone(String(inv?.phone ?? "")) ?? null;
}

export type Started = { ok: true; pendingKey: string | null; tail: string } | { ok: false; error: string };

/** Makes and sends a fresh code (the one before stops working). For a sign-in it also returns the pending key. */
export async function sendCode(db: Db, o: { userId: string; phone: string; purpose: "sign_in" | "enable"; landing?: string | null }): Promise<Started> {
  const api = messagingApi();
  const template = whatsappTemplateFor("otp");
  if (!api || !template) return { ok: false, error: "WhatsApp codes aren't set up yet." };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const pendingKey = o.purpose === "sign_in" ? randomBytes(32).toString("base64url") : null;
  const tail = o.phone.slice(-4);
  const { error } = await db.from("sign_in_codes").upsert({
    user_id: o.userId, purpose: o.purpose, code_hash: codeHash(o.userId, code), pending_hash: pendingKey ? pendingHash(pendingKey) : null,
    landing: o.landing ?? null, phone_tail: tail, attempts: 0, expires_at: new Date(Date.now() + CODE_MINUTES * 60_000).toISOString(),
  });
  if (error) {
    console.error("two-step code save", error.code);
    return { ok: false, error: "Couldn't send a code right now. Try again." };
  }
  const sent = await sendWhatsAppTemplate(api, o.phone, template, { "1": code });
  if (!sent.ok) {
    console.error("sign-in code whatsapp", sent.error.slice(0, 160)); // Meta's reason; never the code
    await db.from("sign_in_codes").delete().eq("user_id", o.userId);
    return { ok: false, error: "Couldn't send the code by WhatsApp. Try again in a minute." };
  }
  return { ok: true, pendingKey, tail };
}

/** A code sent again to the same number, for the same waiting sign-in (the pending key stays the same). */
export async function resendCode(db: Db, userId: string, phone: string): Promise<boolean> {
  const api = messagingApi();
  const template = whatsappTemplateFor("otp");
  if (!api || !template) return false;
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { data } = await db.from("sign_in_codes").update({ code_hash: codeHash(userId, code), attempts: 0, expires_at: new Date(Date.now() + CODE_MINUTES * 60_000).toISOString() })
    .eq("user_id", userId).select("user_id");
  if (!data?.length) return false;
  const sent = await sendWhatsAppTemplate(api, phone, template, { "1": code });
  if (!sent.ok) console.error("sign-in code whatsapp", sent.error.slice(0, 160));
  return sent.ok;
}

export type Pending = { userId: string; purpose: "sign_in" | "enable"; landing: string | null; tail: string | null };

/** The sign-in waiting for a code in this browser, if it is still open. */
export async function pendingSignIn(db: Db, pendingKey: string | undefined): Promise<Pending | null> {
  if (!pendingKey || !/^[A-Za-z0-9_-]{43}$/.test(pendingKey)) return null;
  const { data } = await db.from("sign_in_codes").select("user_id, purpose, landing, phone_tail, expires_at, attempts")
    .eq("pending_hash", pendingHash(pendingKey)).eq("purpose", "sign_in").maybeSingle();
  if (!data || Date.parse(data.expires_at) < Date.now() || data.attempts >= MAX_CODE_TRIES) return null;
  return { userId: data.user_id, purpose: "sign_in", landing: data.landing, tail: data.phone_tail };
}

export type Checked = "ok" | "wrong" | "expired";

/** Checks a code. Right: the code is used up. Wrong: one try fewer (after 5, start again). */
export async function checkCode(db: Db, userId: string, purpose: "sign_in" | "enable", code: string): Promise<Checked> {
  if (!/^\d{6}$/.test(code)) return "wrong";
  const { data } = await db.from("sign_in_codes").select("code_hash, attempts, expires_at, purpose").eq("user_id", userId).maybeSingle();
  if (!data || data.purpose !== purpose || Date.parse(data.expires_at) < Date.now() || data.attempts >= MAX_CODE_TRIES) return "expired";
  if (data.code_hash !== codeHash(userId, code)) {
    await db.from("sign_in_codes").update({ attempts: data.attempts + 1 }).eq("user_id", userId);
    return data.attempts + 1 >= MAX_CODE_TRIES ? "expired" : "wrong";
  }
  const { data: gone } = await db.from("sign_in_codes").delete().eq("user_id", userId).eq("code_hash", data.code_hash).select("user_id");
  return gone?.length ? "ok" : "expired"; // two at once: only one gets through
}
