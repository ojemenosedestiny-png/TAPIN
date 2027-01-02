"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { LAST_ACTIVE_COOKIE, LAST_ACTIVE_OPTIONS } from "@/lib/auth/idle";
import { homePath, isRole } from "@/lib/auth/roles";
import { startSessionFor } from "@/lib/auth/session-link";
import { PENDING_COOKIE, checkCode, pendingSignIn, resendCode, staffPhone, type Pending } from "@/lib/auth/whatsapp-code";
import { redeemBackupCode } from "@/lib/auth/backup-codes";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { membershipKey, myMemberships } from "@/lib/team";

export type CodeState = { error?: string; info?: string };
const GONE = "This sign-in has timed out. Sign in again to get a new code.";

/** The WhatsApp code after the password: right → the session is made here, and they land where they were going. */
export async function verifySignInCode(_prev: CodeState, fd: FormData): Promise<CodeState> {
  const code = String(fd.get("code") ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return { error: "Enter the 6-digit code we sent you on WhatsApp." };
  const db = createAdminClient();
  const jar = await cookies();
  const pending = await pendingSignIn(db, jar.get(PENDING_COOKIE)?.value);
  if (!pending) return { error: GONE };
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!(await checkRateLimitShared(`code-ip:${ip}`, { max: 30, windowMs: 15 * 60_000 })).ok) return { error: "Too many tries. Wait 15 minutes." };

  const result = await checkCode(db, pending.userId, "sign_in", code);
  if (result === "expired") { jar.delete(PENDING_COOKIE); return { error: "Too many wrong codes, or the code is too old. Sign in again to get a new one." }; }
  if (result === "wrong") return { error: "That code isn't right. Check it and try again." };
  return finishSignIn(pending, "password and WhatsApp code");
}

/** A backup code instead of the WhatsApp code (for when WhatsApp can't deliver). Same tries, same limits. */
export async function verifyBackupCode(_prev: CodeState, fd: FormData): Promise<CodeState> {
  const typed = String(fd.get("backup") ?? "");
  if (!typed.trim()) return { error: "Type one of your backup codes, for example K7QM-3XRA." };
  const db = createAdminClient();
  const jar = await cookies();
  const pending = await pendingSignIn(db, jar.get(PENDING_COOKIE)?.value);
  if (!pending) return { error: GONE };
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!(await checkRateLimitShared(`code-ip:${ip}`, { max: 30, windowMs: 15 * 60_000 })).ok) return { error: "Too many tries. Wait 15 minutes." };

  const result = await redeemBackupCode(db, pending.userId, typed);
  if (result === "expired") { jar.delete(PENDING_COOKIE); return { error: "Too many wrong codes, or this sign-in is too old. Sign in again." }; }
  if (result === "wrong") return { error: "That backup code isn't right, or it was used already. Check it and try again." };
  return finishSignIn(pending, "password and backup code");
}

/** The code was right: make the session, record it, and go where they were going. */
async function finishSignIn(pending: Pending, by: string): Promise<CodeState> {
  const db = createAdminClient();
  const jar = await cookies();
  const { data: profile } = await db.from("users").select("id, email, role, school_id").eq("id", pending.userId).maybeSingle();
  if (!profile || !(await startSessionFor(profile.email))) return { error: "Couldn't finish signing you in. Sign in again." };
  jar.delete(PENDING_COOKIE);
  jar.set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);

  const pick = pending.landing ? (await myMemberships(db, profile.id)).find((m) => membershipKey(m.schoolId, m.role) === pending.landing) : null;
  await writeAudit({ schoolId: pick?.schoolId ?? profile.school_id, actorId: profile.id, action: "auth.sign_in", entity: "users", entityId: profile.id, details: { by } });
  if (pick) {
    const { data: switched } = await db.rpc("member_switch", { p_user: profile.id, p_school: pick.schoolId, p_role: pick.role });
    if (switched) redirect(homePath(pick.role, pick.kind));
  }
  redirect(isRole(profile.role) ? homePath(profile.role) : "/");
}

export async function resendSignInCode(_prev: CodeState, _fd: FormData): Promise<CodeState> {
  const db = createAdminClient();
  const pending = await pendingSignIn(db, (await cookies()).get(PENDING_COOKIE)?.value);
  if (!pending) return { error: GONE };
  if (!(await checkRateLimitShared(`code-resend:${pending.userId}`, { max: 3, windowMs: 15 * 60_000 })).ok) return { error: "Codes are limited to 3 every 15 minutes. Use the last one we sent." };
  const phone = await staffPhone(db, pending.userId);
  if (!phone || !(await resendCode(db, pending.userId, phone))) return { error: "Couldn't send a new code. Try again in a minute." };
  return { info: "A new code is on its way." };
}

export async function cancelSignInCode() {
  const jar = await cookies();
  const key = jar.get(PENDING_COOKIE)?.value;
  const db = createAdminClient();
  const pending = await pendingSignIn(db, key);
  if (pending) await db.from("sign_in_codes").delete().eq("user_id", pending.userId);
  jar.delete(PENDING_COOKIE);
  redirect("/login");
}
