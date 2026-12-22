"use server";

import { cookies, headers } from "next/headers";
import { LAST_SIGN_IN_COOKIE, LAST_SIGN_IN_OPTIONS } from "@/lib/auth/sign-in-pages";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { normaliseNgPhone } from "@/lib/phone";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { LAST_ACTIVE_COOKIE, LAST_ACTIVE_OPTIONS } from "@/lib/auth/idle";
import { lockKey, lockedFor, lockedText, rightPassword, wrongPassword } from "@/lib/auth/lockout";
import { auditParent } from "@/lib/auth/family-audit";

export type ParentLoginState = { step: "phone" | "code"; phone?: string; error?: string; info?: string };

const SENT = "If this number is registered with a school, a 6-digit code is on its way by WhatsApp.";

/** Step 1: phone number → code. Only guardians' numbers get one; the answer is the same either way. */
export async function requestCode(_prev: ParentLoginState, formData: FormData): Promise<ParentLoginState> {
  const phone = normaliseNgPhone(String(formData.get("phone") ?? ""));
  if (!phone) return { step: "phone", error: "Enter your mobile number, e.g. 0803 123 4567." };

  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!(await checkRateLimitShared(`parent-otp-ip:${ip}`, { max: 10, windowMs: 60 * 60_000 })).ok || !(await checkRateLimitShared(`parent-otp:${phone}`, { max: 3, windowMs: 15 * 60_000 })).ok) {
    return { step: "phone", error: "Too many codes requested. Wait 15 minutes and try again." };
  }

  const { data: known } = await createAdminClient().rpc("guardian_phone_exists", { p_phone: phone });
  if (known) {
    const supabase = await createClient();
    const { error } = await supabase.auth.signInWithOtp({ phone, options: { shouldCreateUser: true, channel: "sms" } });
    if (error) {
      console.error("parent otp", error.message);
      return { step: "phone", error: "We couldn't send a code right now. Please try again in a few minutes." };
    }
  }
  return { step: "code", phone, info: SENT };
}

/** Step 2: the code → signed in. */
export async function verifyCode(_prev: ParentLoginState, formData: FormData): Promise<ParentLoginState> {
  const phone = normaliseNgPhone(String(formData.get("phone") ?? ""));
  const token = String(formData.get("code") ?? "").replace(/\s/g, "");
  if (!phone) return { step: "phone", error: "Start again with your number." };
  if (!/^\d{6}$/.test(token)) return { step: "code", phone, error: "Enter the 6-digit code we sent you on WhatsApp." };
  if (!(await checkRateLimitShared(`parent-verify:${phone}`, { max: 6, windowMs: 15 * 60_000 })).ok) {
    return { step: "code", phone, error: "Too many wrong codes. Ask for a new code in 15 minutes." };
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ phone, token, type: "sms" });
  if (error) return { step: "code", phone, error: "That code didn't work or has expired. Check it, or ask for a new one." };
  await auditParent(phone, "parent.sign_in", { by: "WhatsApp code" });
  const jar = await cookies();
  jar.set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);
  jar.set(LAST_SIGN_IN_COOKIE, "parent", LAST_SIGN_IN_OPTIONS); // a school's address opens on the parent sign-in next time
  redirect("/parent");
}

export async function parentSignOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  (await cookies()).delete(LAST_ACTIVE_COOKIE);
  redirect("/parent/login");
}

/** For parents who chose a password on their page: phone and password instead of a code. */
export async function signInWithPassword(_prev: ParentLoginState, formData: FormData): Promise<ParentLoginState> {
  const phone = normaliseNgPhone(String(formData.get("phone") ?? ""));
  const password = String(formData.get("password") ?? "");
  if (!phone || !password) return { step: "phone", error: "Enter your mobile number and your password." };
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!(await checkRateLimitShared(`parent-pw-ip:${ip}`, { max: 20, windowMs: 15 * 60_000 })).ok || !(await checkRateLimitShared(`parent-pw:${phone}`, { max: 5, windowMs: 15 * 60_000 })).ok) {
    return { step: "phone", error: "Too many tries. Wait 15 minutes, or sign in with a code instead." };
  }
  const key = lockKey("parent", phone);
  const locked = await lockedFor(key);
  if (locked) return { step: "phone", error: `${lockedText(locked)} Or sign in with a code instead.` };
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ phone, password });
  if (error) {
    const now = await wrongPassword(key);
    if (now) {
      await auditParent(phone, "parent.locked", { minutes: now });
      return { step: "phone", error: `${lockedText(now)} Or sign in with a code instead.` };
    }
    return { step: "phone", error: "That number and password don't match. Check them, or sign in with a code instead." };
  }
  await rightPassword(key);
  await auditParent(phone, "parent.sign_in", { by: "password" });
  const jar = await cookies();
  jar.set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);
  jar.set(LAST_SIGN_IN_COOKIE, "parent", LAST_SIGN_IN_OPTIONS);
  redirect("/parent");
}
