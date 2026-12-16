"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { writeAudit } from "@/lib/audit";
import { requireSchoolArea } from "@/lib/auth/session";
import { oneLine } from "@/lib/church-reports";
import { schoolHas, type Feature } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { fieldErrors } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";

async function churchWith(feature: Feature) {
  const user = await requireSchoolArea("settings");
  const db = createAdminClient();
  return user.schoolKind === "church" && (await schoolHas(db, user.schoolId, "church_checkin")) && (await schoolHas(db, user.schoolId, feature)) ? { user, db } : null;
}

const followupSchema = z.object({
  enabled: z.boolean(),
  message: z.string().transform(oneLine).pipe(z.string().max(400, "At most 400 characters.")),
}).refine((v) => (v.enabled ? v.message.length >= 10 : !v.message || v.message.length >= 10), { path: ["message"], message: "Write at least a short sentence." });

/** The church's own words to first-time families, sent the Monday after their visit. */
export async function saveFollowup(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await churchWith("first_timer_followup");
  if (!ctx) return { errors: { _form: "First-timer follow-up isn't part of your package." } };
  const { user, db } = ctx;
  const parsed = followupSchema.safeParse({ enabled: fd.get("enabled") === "on", message: String(fd.get("message") ?? "") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { enabled, message } = parsed.data;
  const { error } = await db.from("church_alert_settings").upsert({ school_id: user.schoolId, followup_enabled: enabled, followup_message: message || null, updated_by: user.id, updated_at: new Date().toISOString() }, { onConflict: "school_id" });
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "church.followup", entity: "church_alert_settings", entityId: user.schoolId, details: { enabled } });
  revalidatePath("/settings");
  return { ok: enabled ? "Saved. First-timers hear from you on Mondays." : "Saved. No message goes to first-timers." };
}

/** Makes the hall screen's secret link, or a new one (the old one then stops working). */
export async function makeHallLink(): Promise<ActionState> {
  const ctx = await churchWith("hall_screen");
  if (!ctx) return { errors: { _form: "The hall screen isn't part of your package." } };
  const { user, db } = ctx;
  const { error } = await db.from("church_hall_settings").upsert({ school_id: user.schoolId, code: randomBytes(12).toString("base64url"), updated_by: user.id, updated_at: new Date().toISOString() }, { onConflict: "school_id" });
  if (error) return { errors: { _form: "Could not make the link. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "church.hall", entity: "church_hall_settings", entityId: user.schoolId });
  revalidatePath("/settings");
  return { ok: "Link ready. Open it on the hall's projector computer." };
}
