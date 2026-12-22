"use server";

import { revalidatePath } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { myMemberships } from "@/lib/team";
import { TWO_STEP_ROLES, checkCode, codesReady, sendCode, staffPhone } from "@/lib/auth/whatsapp-code";

export type TwoStepState = { step?: "code" | "on" | "off"; tail?: string; error?: string };

async function mayUse(userId: string) {
  return (await myMemberships(createAdminClient(), userId)).some((m) => (TWO_STEP_ROLES as readonly string[]).includes(m.role));
}

/** Turning it on: a code to their WhatsApp first, so we know the number works before it guards their sign-in. */
export async function startWhatsAppTwoStep(_prev: TwoStepState, _fd: FormData): Promise<TwoStepState> {
  const user = await requireArea("account");
  if (!(await mayUse(user.id))) return { error: "Two-step sign-in by WhatsApp is for the Director and the accountant." };
  if (!codesReady()) return { error: "WhatsApp codes aren't set up yet." };
  if (!(await checkRateLimitShared(`two-step-on:${user.id}`, { max: 3, windowMs: 15 * 60_000 })).ok) return { error: "Codes are limited to 3 every 15 minutes." };
  const db = createAdminClient();
  const phone = await staffPhone(db, user.id);
  if (!phone) return { error: "There's no WhatsApp number on your staff record. Ask the school office to add it first." };
  const sent = await sendCode(db, { userId: user.id, phone, purpose: "enable" });
  return sent.ok ? { step: "code", tail: sent.tail } : { error: sent.error };
}

export async function confirmWhatsAppTwoStep(_prev: TwoStepState, fd: FormData): Promise<TwoStepState> {
  const user = await requireArea("account");
  const db = createAdminClient();
  const result = await checkCode(db, user.id, "enable", String(fd.get("code") ?? "").replace(/\s/g, ""));
  if (result === "wrong") return { step: "code", error: "That code isn't right. Check it and try again." };
  if (result === "expired") return { error: "That code is too old or was tried too many times. Start again." };
  const { error } = await db.from("users").update({ whatsapp_two_step: true }).eq("id", user.id);
  if (error) return { error: "Couldn't turn it on. Try again." };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "auth.two_step_on", entity: "users", entityId: user.id });
  revalidatePath("/account");
  return { step: "on" };
}

export async function turnOffWhatsAppTwoStep(_prev: TwoStepState, _fd: FormData): Promise<TwoStepState> {
  const user = await requireArea("account");
  const { error } = await createAdminClient().from("users").update({ whatsapp_two_step: false }).eq("id", user.id);
  if (error) return { error: "Couldn't turn it off. Try again." };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "auth.two_step_off", entity: "users", entityId: user.id });
  revalidatePath("/account");
  return { step: "off" };
}
