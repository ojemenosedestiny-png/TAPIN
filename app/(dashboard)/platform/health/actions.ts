"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { normaliseNgPhone } from "@/lib/phone";
import { sendToOwner } from "@/lib/owner-alerts-server";
import type { ActionState } from "@/components/forms/field";

const schema = z.object({
  phone: z.string().trim().max(30).transform((v, ctx) => {
    if (!v) return null;
    const p = normaliseNgPhone(v);
    if (!p) ctx.addIssue({ code: "custom", message: "Enter a Nigerian mobile number, e.g. 0803 123 4567." });
    return p;
  }),
  enabled: z.literal("on").optional(),
  daily_report: z.literal("on").optional(),
});

/** The owner's own WhatsApp number for kiosk alerts. Only the super admin can read or change it. */
export async function saveOwnerAlerts(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireArea("platform");
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: { phone: parsed.error.issues[0]?.message ?? "Check the number." } };
  const row = { phone: parsed.data.phone, enabled: !!parsed.data.enabled, daily_report: !!parsed.data.daily_report, updated_at: new Date().toISOString() };
  const { error } = await createAdminClient().from("owner_alert_settings").upsert({ id: true, ...row });
  if (error) return { errors: { _form: "Couldn't save. Has the owner alerts database update been run?" } };
  // The number itself stays out of the audit log.
  await writeAudit({ schoolId: null, actorId: user.id, action: "owner_alerts.save", entity: "owner_alert_settings", details: { has_phone: !!row.phone, enabled: row.enabled, daily_report: row.daily_report } });
  revalidatePath("/platform/health");
  return { ok: row.phone ? "Saved. Alerts go to your WhatsApp." : "Saved. No number, so no alerts are sent." };
}

/** Sends one test message to the saved number. */
export async function sendOwnerTest(prev: ActionState): Promise<ActionState> {
  void prev;
  await requireArea("platform");
  const { data } = await createAdminClient().from("owner_alert_settings").select("phone").eq("id", true).maybeSingle();
  if (!data?.phone) return { errors: { _form: "Save your number first." } };
  const r = await sendToOwner(data.phone as string, "✅ Test from TapIn: kiosk alerts will reach you on this WhatsApp.");
  return r.ok ? { ok: "Test sent. Check your WhatsApp." } : { errors: { _form: `WhatsApp didn't take it: ${r.error}` } };
}

const statusSchema = z.object({ id: z.coerce.number().int().positive(), status: z.enum(["open", "ignored", "fixed"]) });

/** Ignore an error (no more WhatsApp about it), mark it fixed (it opens again if it comes back), or reopen it. */
export async function setAppErrorStatus(formData: FormData): Promise<void> {
  const user = await requireArea("platform");
  const parsed = statusSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return;
  const { error } = await createAdminClient().from("app_errors").update({ status: parsed.data.status }).eq("id", parsed.data.id);
  if (error) return;
  await writeAudit({ schoolId: null, actorId: user.id, action: `app_error.${parsed.data.status}`, entity: "app_errors", entityId: String(parsed.data.id) });
  revalidatePath("/platform/health");
}
