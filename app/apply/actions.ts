"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { siteSchool } from "@/lib/brand-server";
import { APPLICATION_CODE, applicationSchema } from "@/lib/admissions";
import { addDocument, createApplication, removeDocument, startAdmissionPayment } from "@/lib/admissions-server";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import type { ActionState } from "@/components/forms/field";

const clientIp = async () => (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
const TOO_MANY = { errors: { _form: "Too many tries. Please wait a few minutes and try again." } };

/** The public form: saves the application and opens its status page (where the fee is paid and documents uploaded). */
export async function submitApplication(_prev: ActionState, form: FormData): Promise<ActionState> {
  if (String(form.get("website") ?? "")) return { errors: { _form: "Something went wrong. Please try again." } }; // a robot filled the hidden field
  const school = await siteSchool();
  if (!school || school.kind !== "school") return { errors: { _form: "Open the application form from your school's own link." } };
  const ip = await clientIp();
  if (!(await checkRateLimitShared(`apply:${ip}`, { max: 6, windowMs: 60 * 60_000 })).ok) return TOO_MANY;

  const parsed = applicationSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const i of parsed.error.issues) errors[String(i.path[0])] ??= i.message;
    return { errors };
  }
  const r = await createApplication(createAdminClient(), school.id, parsed.data);
  if (!r.ok) return { errors: { _form: r.error } };
  redirect(`/apply/${r.code}`);
}

/** One document from the family. The file arrives already shrunk if it was a big photo. */
export async function uploadDocument(_prev: ActionState, form: FormData): Promise<ActionState> {
  const code = String(form.get("code") ?? "");
  if (!APPLICATION_CODE.test(code)) return { errors: { _form: "This application wasn't found." } };
  const ip = await clientIp();
  const limited = !(await checkRateLimitShared(`apply-doc:${ip}`, { max: 30, windowMs: 10 * 60_000 })).ok
    || !(await checkRateLimitShared(`apply-doc-code:${code}`, { max: 20, windowMs: 10 * 60_000 })).ok;
  if (limited) return TOO_MANY;
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { errors: { file: "Choose a photo or a PDF." } };
  const r = await addDocument(createAdminClient(), code, String(form.get("label") ?? ""), file);
  if (!r.ok) return { errors: { _form: r.error } };
  revalidatePath(`/apply/${code}`);
  return { ok: "Uploaded." };
}

export async function deleteDocument(_prev: ActionState, form: FormData): Promise<ActionState> {
  const code = String(form.get("code") ?? "");
  if (!APPLICATION_CODE.test(code)) return { errors: { _form: "This application wasn't found." } };
  if (!(await checkRateLimitShared(`apply-doc-code:${code}`, { max: 20, windowMs: 10 * 60_000 })).ok) return TOO_MANY;
  const r = await removeDocument(createAdminClient(), code, String(form.get("id") ?? ""));
  if (!r.ok) return { errors: { _form: r.error } };
  revalidatePath(`/apply/${code}`);
  return { ok: "Removed." };
}

/** Opens the Flutterwave checkout for the form fee. */
export async function payFormFee(_prev: ActionState, form: FormData): Promise<ActionState> {
  const code = String(form.get("code") ?? "");
  if (!APPLICATION_CODE.test(code)) return { errors: { _form: "This application wasn't found." } };
  const ip = await clientIp();
  const limited = !(await checkRateLimitShared(`apply-pay:${ip}`, { max: 10, windowMs: 10 * 60_000 })).ok
    || !(await checkRateLimitShared(`apply-pay-code:${code}`, { max: 10, windowMs: 10 * 60_000 })).ok;
  if (limited) return TOO_MANY;
  const r = await startAdmissionPayment(createAdminClient(), code, { clientIp: ip === "unknown" ? undefined : ip });
  if (!r.ok) return { errors: { _form: r.error } };
  redirect(r.url);
}
