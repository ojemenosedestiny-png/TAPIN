"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { startFeePayment } from "@/lib/fees-server";
import { BILL_CODE } from "@/lib/fees";
import { parseNairaToKobo } from "@/lib/money";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import type { ActionState } from "@/components/forms/field";

/** The parent chose an amount: start the Flutterwave checkout and send them there. */
export async function payBill(_prev: ActionState, form: FormData): Promise<ActionState> {
  const code = String(form.get("code") ?? "");
  if (!BILL_CODE.test(code)) return { errors: { _form: "This bill wasn't found. Please check the link with the school." } };
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const limited = !(await checkRateLimitShared(`fee-pay:${ip}`, { max: 10, windowMs: 10 * 60_000 })).ok
    || !(await checkRateLimitShared(`fee-pay-bill:${code}`, { max: 10, windowMs: 10 * 60_000 })).ok;
  if (limited) return { errors: { _form: "Too many tries. Please wait a few minutes and try again." } };
  const amountKobo = parseNairaToKobo(String(form.get("amount") ?? ""));
  if (!amountKobo) return { errors: { amount: "Enter the amount in naira, for example 50000." } };
  const r = await startFeePayment(createAdminClient(), { code, amountKobo, source: "link", clientIp: ip === "unknown" ? undefined : ip });
  if (!r.ok) return { errors: { amount: r.error } };
  redirect(r.url);
}
