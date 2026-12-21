"use server";

import { isAdminRole } from "@/lib/auth/roles";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { schoolHas } from "@/lib/plans";
import { normaliseNgPhone } from "@/lib/phone";
import { safetyAudit } from "@/lib/safety-server";
import type { ActionState } from "@/components/forms/field";

const MAX_LEADS = 5;

const minutes = z.coerce.number().int().min(5, "At least 5 minutes.").max(240, "At most 240 minutes.");

/**
 * A school admin chooses the principal and two or more safety leads (in escalation order), each with a WhatsApp
 * number. Only these people can see help requests and incidents.
 */
export async function saveSafetyPeople(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  if (!isAdminRole(user.role)) return { errors: { _form: "Only a school admin can choose the safety leads." } };
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "child_safety"))) return { errors: { _form: "Child safety isn't switched on for your school." } };
  const errors: Record<string, string> = {};
  const within = minutes.safeParse(fd.get("open_within"));
  if (!within.success) errors.open_within = within.error.issues[0]!.message;
  const tpl = (k: string) => {
    const v = String(fd.get(k) ?? "").replace(/\s+/g, " ").trim();
    if (v.length < 5 || v.length > 300) errors[k] = "Between 5 and 300 characters.";
    else if (!v.includes("{first_name}")) errors[k] = "Include {first_name}, so parents know which child.";
    return v;
  };
  const affectedTpl = tpl("incident_affected_template");
  const wellbeingNote = tpl("wellbeing_note");
  const minSigns = z.coerce.number().int().min(1).max(5).safeParse(fd.get("wellbeing_min_signs"));
  if (!minSigns.success) errors.wellbeing_min_signs = "Between 1 and 5.";
  const drop = z.coerce.number().int().min(20).max(90).safeParse(fd.get("wellbeing_drop_percent"));
  if (!drop.success) errors.wellbeing_drop_percent = "Between 20 and 90.";
  const involvedTpl = tpl("incident_involved_template");

  const pick = (u: FormDataEntryValue | null, p: FormDataEntryValue | null, key: string) => {
    const userId = typeof u === "string" ? u.trim() : "";
    if (!userId) return null;
    const phone = normaliseNgPhone(typeof p === "string" ? p : "");
    if (!phone) { errors[`${key}_phone`] = "Enter a Nigerian WhatsApp number, e.g. 0803 123 4567."; return null; }
    return { userId, phone };
  };
  const principal = pick(fd.get("principal_user"), fd.get("principal_phone"), "principal");
  if (!principal && !errors.principal_phone) errors.principal_user = "Choose the principal.";
  const leads = Array.from({ length: MAX_LEADS }, (_, i) => pick(fd.get(`lead_user_${i + 1}`), fd.get(`lead_phone_${i + 1}`), `lead_${i + 1}`)).filter((x): x is { userId: string; phone: string } => !!x);
  const ids = [principal?.userId, ...leads.map((l) => l.userId)].filter(Boolean);
  if (new Set(ids).size !== ids.length) errors._form = "Each person can appear once: the principal isn't also a lead.";
  if (leads.length < 2 && !Object.keys(errors).some((k) => k.startsWith("lead_"))) errors.lead_user_2 = "Choose at least two safety leads.";
  if (Object.keys(errors).length) return { errors };

  const { data: logins } = await db.from("school_members").select("user_id").eq("school_id", user.schoolId).in("user_id", ids as string[]);
  if (new Set((logins ?? []).map((l) => l.user_id)).size !== ids.length) return { errors: { _form: "Choose people with a login at your school." } };

  const rows = [
    { school_id: user.schoolId, user_id: principal!.userId, role: "principal", position: 1, phone: principal!.phone },
    ...leads.map((l, i) => ({ school_id: user.schoolId, user_id: l.userId, role: "lead", position: i + 1, phone: l.phone })),
  ].map((r) => ({ ...r, updated_at: new Date().toISOString() }));
  const { error: delErr } = await db.from("safety_people").delete().eq("school_id", user.schoolId);
  if (delErr) return { errors: { _form: "Could not save. Please try again." } };
  const { error } = await db.from("safety_people").insert(rows);
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await db.from("safety_settings").upsert({
    school_id: user.schoolId, open_within_minutes: within.data!, incident_affected_template: affectedTpl, incident_involved_template: involvedTpl,
    wellbeing_enabled: fd.get("wellbeing_enabled") === "on", wellbeing_min_signs: minSigns.data!, wellbeing_drop_percent: drop.data!, wellbeing_note: wellbeingNote,
    updated_by: user.id, updated_at: new Date().toISOString(),
  }, { onConflict: "school_id" });
  await safetyAudit(db, { schoolId: user.schoolId, actorId: user.id, action: "people.saved", entity: "settings" });
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "safety.people", entity: "safety_people", entityId: user.schoolId, details: { leads: leads.length, open_within: within.data } });
  revalidatePath("/settings");
  return { ok: `Saved: the principal and ${leads.length} safety leads.` };
}
