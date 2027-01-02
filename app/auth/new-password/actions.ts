"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { fieldErrors, passwordSchema } from "@/lib/validation";
import { writeAudit } from "@/lib/audit";

export type NewPasswordState = { errors?: Record<string, string> };

const schema = z
  .object({ password: passwordSchema, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The two passwords don't match.", path: ["confirm"] });

export async function setNewPassword(_prev: NewPasswordState, formData: FormData): Promise<NewPasswordState> {
  const parsed = schema.safeParse({ password: formData.get("password"), confirm: formData.get("confirm") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { errors: { _form: "This reset link has expired. Ask for a new one." } };
  // Two-factor login on: the authenticator code first (Supabase refuses the change without it), same limits as sign-in.
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
    const code = String(formData.get("code") ?? "").replace(/\s/g, "");
    if (!/^\d{6}$/.test(code)) return { errors: { code: "Enter the 6-digit code from your authenticator app." } };
    const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    if (!(await checkRateLimitShared(`mfa:${auth.user.id}:${ip}`, { max: 6, windowMs: 15 * 60_000 })).ok || !(await checkRateLimitShared(`mfa-account:${auth.user.id}`, { max: 12, windowMs: 60 * 60_000 })).ok) {
      return { errors: { _form: "Too many wrong codes. Wait 15 minutes, then try again." } };
    }
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const factor = factors?.totp?.find((f) => f.status === "verified");
    const verified = factor ? await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code }) : null;
    if (!verified || verified.error) return { errors: { code: "That code didn't work. Check the time on your phone is correct, and use the newest code." } };
  }
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return { errors: { _form: error.message.includes("different") ? "Choose a password you haven't used here before." : "Could not change the password. Try again." } };
  const { data: profile } = await supabase.from("users").select("school_id").eq("id", auth.user.id).maybeSingle();
  await writeAudit({ schoolId: profile?.school_id ?? null, actorId: auth.user.id, action: "user.password_reset", entity: "users", entityId: auth.user.id, details: { via: "email" } });
  redirect("/");
}
