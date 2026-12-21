"use server";

import { isAdminRole } from "@/lib/auth/roles";
import { addTeamMember } from "@/lib/team";
import { revalidatePath } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import { FEATURES, isPlan, type Feature } from "@/lib/plans";
import { createSchoolSchema, createStaffUserSchema, fieldErrors } from "@/lib/validation";
import { idSchema } from "@/lib/validation";

export type FormState = { ok?: string; errors?: Record<string, string> };

export async function createSchool(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const parsed = createSchoolSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };

  const db = createAdminClient();
  const { data, error } = await db.from("schools").insert(parsed.data).select("id, name").single();
  if (error) return { errors: { _form: "Could not create the school. Please try again." } };

  await writeAudit({
    schoolId: data.id, actorId: actor.id, action: "school.create", entity: "schools", entityId: data.id,
    details: { name: data.name },
  });
  revalidatePath("/platform");
  return { ok: `${data.name} created.` };
}

export async function createSchoolUser(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const parsed = createStaffUserSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const input = parsed.data;

  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("id, kind").eq("id", input.school_id).maybeSingle();
  if (!school) return { errors: { school_id: "School not found." } };
  // An office or a church starts with its admin. A school starts with its Director, who adds everyone else.
  if (!isAdminRole(input.role) && input.role !== "teacher") return { errors: { role: "Choose a role from the list." } };
  if (school.kind !== "school" && input.role !== "school_admin") return { errors: { role: "Organisations and churches have admin logins only." } };

  const added = await addTeamMember(db, { schoolId: input.school_id, name: input.name, email: input.email, password: input.password, role: input.role });
  if (!added.ok) return { errors: { [added.field]: added.error } };

  await writeAudit({
    schoolId: input.school_id, actorId: actor.id, action: "user.create", entity: "users", entityId: added.id,
    details: { email: input.email, role: input.role, existing_login: added.existing },
  });
  revalidatePath("/platform");
  return { ok: added.existing
    ? `${input.email} already has a TapIn login, so they keep their own name and password. They can switch to this school from the menu.`
    : `Account created for ${input.name}. Share the password with them securely.` };
}

/** "Book a demo" requests: mark one as called (or back to waiting). */
export async function setDemoHandled(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { errors: { _form: "Invalid request." } };
  const handled = formData.get("handled") === "1";
  const supabase = await createClient(); // RLS: super admin only
  const { error } = await supabase.from("demo_requests").update({ handled_at: handled ? new Date().toISOString() : null }).eq("id", id);
  if (error) return { errors: { _form: "Could not update the request." } };
  await writeAudit({ schoolId: null, actorId: actor.id, action: "demo.handled", entity: "demo_requests", entityId: id, details: { handled } });
  revalidatePath("/platform");
  return { ok: handled ? "Marked as called." : "Moved back to waiting." };
}

/** Edits a school's name, hours, timezone or SMS sender name. */
export async function updateSchool(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { errors: { _form: "Invalid school." } };
  const parsed = createSchoolSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const plan = formData.get("plan");
  if (plan !== null && !isPlan(plan)) return { errors: { plan: "Choose a package." } };
  let { error } = await createAdminClient().from("schools").update(plan ? { ...parsed.data, plan } : parsed.data).eq("id", id.data);
  // Database not updated yet (no plan column): save everything else.
  if (error && plan && (error.code === "PGRST204" || error.code === "42703")) ({ error } = await createAdminClient().from("schools").update(parsed.data).eq("id", id.data));
  if (error?.message.includes("has_children")) return { errors: { _form: "The type can't change to or from Church once there are children on record." } };
  if (error) return { errors: { _form: "Could not save the school." } };
  await writeAudit({ schoolId: id.data, actorId: actor.id, action: "school.edit", entity: "schools", entityId: id.data, details: { name: parsed.data.name, plan } });
  revalidatePath("/platform");
  revalidatePath("/platform/billing");
  return { ok: `${parsed.data.name} saved.` };
}

const dateOrNull = (v: FormDataEntryValue | null): string | null | undefined => {
  if (typeof v !== "string" || !v) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) ? v : undefined;
};

/** The module switches in the form: On or Off with optional dates, or back to the package. Only built modules. */
async function readModules(db: ReturnType<typeof createAdminClient>, formData: FormData) {
  const { data } = await db.from("modules").select("key, name").eq("built", true);
  const set: { module: string; enabled: boolean; starts_on: string | null; ends_on: string | null }[] = [];
  const cleared: string[] = [];
  for (const m of (data ?? []) as { key: string; name: string }[]) {
    const v = formData.get(`m_${m.key}`);
    if (v !== "on" && v !== "off") {
      if (v === "package") cleared.push(m.key);
      continue;
    }
    const starts = dateOrNull(formData.get(`ms_${m.key}`));
    const ends = dateOrNull(formData.get(`me_${m.key}`));
    if (starts === undefined || ends === undefined) return { error: `Check the dates for ${m.name}.` };
    if (starts && ends && ends < starts) return { error: `${m.name}: the last day is before the first day.` };
    set.push({ module: m.key, enabled: v === "on", starts_on: starts, ends_on: ends });
  }
  return { set, cleared };
}

/**
 * One school's modules, and its exceptions to its package: each feature follows the package, or is switched on or
 * off for this school alone. Takes effect at once, everywhere.
 */
export async function setSchoolFeatures(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { errors: { _form: "Invalid school." } };
  const db = createAdminClient();
  const now = new Date().toISOString();
  const modules = formData.get("modules") === "1" ? await readModules(db, formData) : null;
  if (modules?.error) return { errors: { _form: modules.error } };
  const set: { school_id: string; feature: Feature; enabled: boolean; updated_by: string; updated_at: string }[] = [];
  const cleared: Feature[] = [];
  for (const f of FEATURES) {
    const v = formData.get(`f_${f}`);
    if (v === "on" || v === "off") set.push({ school_id: id.data, feature: f, enabled: v === "on", updated_by: actor.id, updated_at: now });
    else cleared.push(f);
  }
  if (set.length) {
    const { error } = await db.from("school_features").upsert(set, { onConflict: "school_id,feature" });
    if (error) return { errors: { _form: "Could not save the features." } };
  }
  if (cleared.length) {
    const { error } = await db.from("school_features").delete().eq("school_id", id.data).in("feature", cleared);
    if (error) return { errors: { _form: "Could not save the features." } };
  }
  if (modules?.set?.length) {
    const rows = modules.set.map((m) => ({ ...m, school_id: id.data, updated_by: actor.id, updated_at: now }));
    const { error } = await db.from("school_modules").upsert(rows, { onConflict: "school_id,module" });
    if (error) return { errors: { _form: "Could not save the modules." } };
  }
  if (modules?.cleared?.length) {
    const { error } = await db.from("school_modules").delete().eq("school_id", id.data).in("module", modules.cleared);
    if (error) return { errors: { _form: "Could not save the modules." } };
  }
  if (modules) {
    await writeAudit({
      schoolId: id.data, actorId: actor.id, action: "school.modules", entity: "school_modules", entityId: id.data,
      details: Object.fromEntries(modules.set!.map((m) => [m.module, { on: m.enabled, from: m.starts_on, to: m.ends_on }])),
    });
  }
  await writeAudit({
    schoolId: id.data, actorId: actor.id, action: "school.features", entity: "school_features", entityId: id.data,
    details: Object.fromEntries(set.map((s) => [s.feature, s.enabled])),
  });
  revalidatePath("/platform");
  return { ok: modules ? "Modules saved." : "Features saved." };
}

/**
 * Deletes a school and everything in it (students, staff, attendance, cards, logins, photos). Only for schools
 * with no invoices or payments on record, and only after typing the school's name.
 */
export async function deleteSchool(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { errors: { _form: "Invalid school." } };
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("id, name").eq("id", id.data).maybeSingle();
  if (!school) return { errors: { _form: "That school wasn't found." } };
  if (String(formData.get("confirm") ?? "").trim().toLowerCase() !== school.name.trim().toLowerCase()) {
    return { errors: { _form: "Type the school's name exactly to confirm." } };
  }
  const [{ count: invoices }, { count: payments }] = await Promise.all([
    db.from("invoices").select("id", { count: "exact", head: true }).eq("school_id", school.id),
    db.from("parent_payments").select("id", { count: "exact", head: true }).eq("school_id", school.id),
  ]);
  if (invoices || payments) return { errors: { _form: "This school has invoices or payments on record, so it can't be deleted." } };

  // Only people whose every role is at this school lose their login.
  const { data: here } = await db.from("school_members").select("user_id").eq("school_id", school.id);
  const ids = [...new Set((here ?? []).map((m) => m.user_id as string))];
  const { data: elsewhere } = ids.length ? await db.from("school_members").select("user_id").in("user_id", ids).neq("school_id", school.id) : { data: [] };
  const shared = new Set((elsewhere ?? []).map((m) => m.user_id as string));
  const { data: files } = await db.storage.from("photos").list(school.id, { limit: 1000 });
  const { error } = await db.from("schools").delete().eq("id", school.id);
  if (error) return { errors: { _form: "Could not delete the school. Please try again." } };
  for (const id of ids) if (!shared.has(id)) await db.auth.admin.deleteUser(id).catch(() => {});
  if (files?.length) await db.storage.from("photos").remove(files.map((f) => `${school.id}/${f.name}`)).catch(() => {});
  await writeAudit({ schoolId: null, actorId: actor.id, action: "school.delete", entity: "schools", entityId: school.id, details: { name: school.name } });
  revalidatePath("/platform");
  revalidatePath("/platform/billing");
  return { ok: `${school.name} was deleted.` };
}
