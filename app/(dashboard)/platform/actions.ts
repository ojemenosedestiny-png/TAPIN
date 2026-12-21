"use server";

import { isAdminRole, isOrgKind, isRole, roleLabel, type Role } from "@/lib/auth/roles";
import { pickRole } from "@/lib/auth/sign-in-pages";
import { deliverInvite, type Delivery } from "@/lib/invite-send";
import { addTeamMember } from "@/lib/team";
import { revalidatePath } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import { unusedPassword, type Invite } from "@/lib/invites";
import { FEATURES, FEATURE_LABEL, isPlan, type Feature } from "@/lib/plans";
import { brandingSchema, changedFields, logoBytes, personSchema } from "@/lib/school-schema";
import { ROOT_DOMAIN } from "@/lib/school-site";
import { createSchoolSchema, fieldErrors, idSchema } from "@/lib/validation";

export type FormState = { ok?: string; errors?: Record<string, string>; /** A set-password link to pass on, shown once. */ invite?: Invite | null; schoolId?: string };

type Db = ReturnType<typeof createAdminClient>;

/** Saves a school's logo where the school's own Settings page saves it, and removes the one it replaces. */
async function storeLogo(db: Db, schoolId: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  const path = `${schoolId}/logo-${Date.now()}.png`;
  const { data: before } = await db.from("schools").select("logo_url").eq("id", schoolId).maybeSingle();
  const { error: upErr } = await db.storage.from("photos").upload(path, new Blob([bytes], { type: "image/png" }), { contentType: "image/png" });
  if (upErr) return false;
  const { error } = await db.from("schools").update({ logo_url: path }).eq("id", schoolId);
  if (error) {
    await db.storage.from("photos").remove([path]);
    return false;
  }
  const old = before?.logo_url as string | null | undefined;
  if (old && old !== path && old.startsWith(`${schoolId}/`)) await db.storage.from("photos").remove([old]);
  return true;
}

/** Adds someone to a school with no password, and makes the link they choose one with (null: they already use TapIn). */
async function addPerson(db: Db, actorId: string, school: { id: string; name: string; kind: string }, person: { name: string; email: string; phone: string | null }, role: Role) {
  const added = await addTeamMember(db, { schoolId: school.id, name: person.name, email: person.email, password: unusedPassword(), role });
  if (!added.ok) return added;
  await writeAudit({ schoolId: school.id, actorId, action: "user.create", entity: "users", entityId: added.id, details: { email: person.email, role, existing_login: added.existing } });
  const delivery = await deliverInvite(db, { userId: added.id, name: person.name, schoolId: school.id, school: school.name, role: roleLabel(role, isOrgKind(school.kind) ? school.kind : "school"), phone: person.phone, actorId });
  return { ok: true as const, existing: added.existing, delivery };
}

/** What to say about a link, and the link itself when it is for the presser to send. */
function linkNote(d: Delivery, name: string): { note: string; invite: Invite | null } {
  if (d.status === "sent") return { note: `${name}'s link was sent to them by WhatsApp.`, invite: null };
  if (d.status === "share") return { note: "", invite: d.invite };
  if (d.status === "signed_in") return { note: "They already use TapIn, so they sign in with their own password.", invite: null };
  return { note: "The link wasn't made: press New link next to their name.", invite: null };
}

const pick = (fd: FormData, prefix: string) => ({ name: fd.get(`${prefix}name`) ?? "", email: fd.get(`${prefix}email`) ?? "", phone: fd.get(`${prefix}phone`) ?? "" });

/** A new school in one go: its details, package, address and look, logo, and its Director's login. */
export async function createSchool(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const form = Object.fromEntries(formData);
  const basics = createSchoolSchema.safeParse(form);
  const look = brandingSchema.safeParse(form);
  const wantsPerson = ["director_name", "director_email", "director_phone"].some((k) => String(formData.get(k) ?? "").trim());
  const person = wantsPerson ? personSchema.safeParse(pick(formData, "director_")) : null;
  const plan = formData.get("plan") ?? "standard";
  const errors: Record<string, string> = {
    ...(basics.success ? {} : fieldErrors(basics.error)),
    ...(look.success ? {} : fieldErrors(look.error)),
    ...(person && !person.success ? Object.fromEntries(Object.entries(fieldErrors(person.error)).map(([k, v]) => [`director_${k}`, v])) : {}),
    ...(isPlan(plan) ? {} : { plan: "Choose a package." }),
  };
  const logo = formData.get("logo") ? logoBytes(formData.get("logo")) : null;
  if (formData.get("logo") && !logo) errors.logo = "That logo couldn't be read. Choose the picture again.";
  if (Object.keys(errors).length || !basics.success || !look.success) return { errors: { ...errors, _form: "Please check the boxes marked in red." } };

  const db = createAdminClient();
  if (person?.success) {
    const { data: taken } = await db.from("users").select("role").eq("email", person.data.email).maybeSingle();
    if (taken?.role === "super_admin") return { errors: { director_email: "This is a TapIn team login. Use the school's own email.", _form: "Please check the boxes marked in red." } };
  }
  const { data: school, error } = await db.from("schools").insert({ ...basics.data, ...look.data, plan }).select("id, name, kind, slug").single();
  if (error?.code === "23505") return { errors: { slug: "Another school already uses this address.", _form: "Please check the boxes marked in red." } };
  if (error) return { errors: { _form: "Could not create the school. Please try again." } };
  await writeAudit({ schoolId: school.id, actorId: actor.id, action: "school.create", entity: "schools", entityId: school.id, details: { name: school.name, package: plan, "web address": school.slug } });

  // The school exists from here on: say plainly what else didn't work, so nobody creates it twice.
  const notes: string[] = [];
  if (logo && !(await storeLogo(db, school.id, logo))) notes.push("The logo didn't upload: add it on the school's page.");
  let invite: Invite | null = null;
  if (person?.success) {
    const added = await addPerson(db, actor.id, school, person.data, school.kind === "school" ? "director" : "school_admin");
    if (!added.ok) notes.push(`The login wasn't made (${added.error}) Add it on the school's page.`);
    else {
      const l = linkNote(added.delivery, person.data.name);
      invite = l.invite;
      if (l.note) notes.push(l.note);
    }
  }
  if (school.slug) notes.push(`To open ${school.slug}.${ROOT_DOMAIN}, add it in Vercel and Cloudflare.`);
  revalidatePath("/platform", "layout");
  return { ok: [`${school.name} created.`, ...notes].join(" "), invite, schoolId: school.id };
}

/** Changes a school's logo from the platform page. */
export async function setLogo(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  const bytes = logoBytes(formData.get("logo"));
  if (!id.success || !bytes) return { errors: { _form: "That logo couldn't be read. Choose the picture again." } };
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("id").eq("id", id.data).maybeSingle();
  if (!school || !(await storeLogo(db, id.data, bytes))) return { errors: { _form: "The logo didn't upload. Please try again." } };
  await writeAudit({ schoolId: id.data, actorId: actor.id, action: "school.logo", entity: "schools", entityId: id.data });
  revalidatePath("/platform", "layout");
  return { ok: "Logo saved." };
}

/** Adds a login to a school. Nobody types a password for them: they choose their own with the link. */
export async function createSchoolUser(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { errors: { _form: "Invalid school." } };
  const parsed = personSchema.safeParse(pick(formData, ""));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const role = formData.get("role");
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("id, name, kind").eq("id", id.data).maybeSingle();
  if (!school) return { errors: { _form: "School not found." } };
  // An office or a church starts with its admin. A school starts with its Director, who adds everyone else.
  if (!isRole(role) || !(isAdminRole(role) || role === "teacher")) return { errors: { role: "Choose a role from the list." } };
  if (school.kind !== "school" && role !== "school_admin") return { errors: { role: "Organisations and churches have admin logins only." } };

  const added = await addPerson(db, actor.id, school, parsed.data, role);
  if (!added.ok) return { errors: { [added.field]: added.error } };
  revalidatePath("/platform", "layout");
  if (added.delivery.status === "signed_in") return { ok: `${parsed.data.email} already has a TapIn login, so they keep their own name and password. They can switch to this school from the menu.` };
  const l = linkNote(added.delivery, parsed.data.name);
  return { ok: [`Login made for ${parsed.data.name}.`, l.note].filter(Boolean).join(" "), invite: l.invite };
}

/** A new set-password link for someone who hasn't signed in yet. The one before it stops working. */
export async function newInvite(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  const userId = idSchema.safeParse(formData.get("user_id"));
  if (!id.success || !userId.success) return { errors: { _form: "Invalid request." } };
  const db = createAdminClient();
  const { data: rows } = await db.from("school_members").select("role, users!inner(name), schools!inner(name, kind)").eq("school_id", id.data).eq("user_id", userId.data);
  const roles = (rows ?? []).filter((r) => isRole(r.role)) as unknown as { role: Role; users: { name: string }; schools: { name: string; kind: string } }[];
  const member = pickRole(roles);
  if (!member) return { errors: { _form: "They don't have a login at this school." } };
  const { data: last } = await db.from("login_invites").select("phone").eq("user_id", userId.data).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const kind = isOrgKind(member.schools.kind) ? member.schools.kind : "school";
  const d = await deliverInvite(db, {
    userId: userId.data, name: member.users.name, schoolId: id.data, school: member.schools.name, role: roleLabel(member.role, kind),
    phone: (last?.phone as string | null | undefined) ?? null, actorId: actor.id,
  });
  if (d.status === "signed_in") return { errors: { _form: "They have already signed in. They can use Forgot password on the sign-in page." } };
  if (d.status === "error") return { errors: { _form: "Could not make a link. Please try again." } };
  return d.status === "sent" ? { ok: `New link sent to ${member.users.name} by WhatsApp.` } : { ok: "New link ready.", invite: d.invite };
}

/**
 * Suspends a school or brings it back. Its dashboards, parent portal and paid extras stop at once; gate taps, safe
 * pickup and the roll call carry on (features.keeps_when_suspended), and nothing is deleted.
 */
export async function setSchoolStatus(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  const status = formData.get("status");
  if (!id.success || (status !== "active" && status !== "suspended")) return { errors: { _form: "Invalid request." } };
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 200);
  const { data, error } = await createAdminClient().from("schools").update({ status }).eq("id", id.data).neq("status", status).select("name").maybeSingle();
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  if (data) await writeAudit({ schoolId: id.data, actorId: actor.id, action: status === "suspended" ? "school.suspend" : "school.reactivate", entity: "schools", entityId: id.data, details: { reason: reason || null } });
  revalidatePath("/platform", "layout");
  return { ok: status === "suspended" ? "School suspended. Gate taps, pickup and roll call carry on." : "School is active again." };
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
  revalidatePath("/platform", "layout");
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
  const FIELDS = { name: "name", kind: "type", plan: "package", timezone: "timezone", resumption_time: "resumption", absence_cutoff_time: "absence cutoff", closing_time: "closing" };
  const { data: was } = await createAdminClient().from("schools").select("*").eq("id", id.data).maybeSingle();
  let { error } = await createAdminClient().from("schools").update(plan ? { ...parsed.data, plan } : parsed.data).eq("id", id.data);
  // Database not updated yet (no plan column): save everything else.
  if (error && plan && (error.code === "PGRST204" || error.code === "42703")) ({ error } = await createAdminClient().from("schools").update(parsed.data).eq("id", id.data));
  if (error?.message.includes("has_children")) return { errors: { _form: "The type can't change to or from Church once there are children on record." } };
  if (error) return { errors: { _form: "Could not save the school." } };
  const before = Object.fromEntries(Object.entries(was ?? {}).map(([k, v]) => [k, k.endsWith("_time") ? String(v).slice(0, 5) : v]));
  const changed = changedFields(before, { ...parsed.data, ...(plan ? { plan } : {}) }, FIELDS);
  if (Object.keys(changed).length) await writeAudit({ schoolId: id.data, actorId: actor.id, action: "school.edit", entity: "schools", entityId: id.data, details: changed });
  revalidatePath("/platform", "layout");
  return { ok: `${parsed.data.name} saved.` };
}

const dateOrNull = (v: FormDataEntryValue | null): string | null | undefined => {
  if (typeof v !== "string" || !v) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) ? v : undefined;
};

/** The module switches in the form: On or Off with optional dates, or back to the package. Only built modules. */
async function readModules(db: ReturnType<typeof createAdminClient>, formData: FormData) {
  const { data } = await db.from("modules").select("key, name").eq("built", true);
  const names = Object.fromEntries((data ?? []).map((m) => [m.key as string, m.name as string]));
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
  return { set, cleared, names };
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
  // As it was, so the history says what changed and nothing else.
  const [{ data: oldModules }, { data: oldFeatures }] = await Promise.all([
    db.from("school_modules").select("module, enabled, starts_on, ends_on").eq("school_id", id.data),
    db.from("school_features").select("feature, enabled").eq("school_id", id.data),
  ]);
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
  const say = (m?: { enabled: boolean; starts_on?: string | null; ends_on?: string | null } | null) =>
    !m ? "package" : [m.enabled ? "on" : "off", m.starts_on && `from ${m.starts_on}`, m.ends_on && `until ${m.ends_on}`].filter(Boolean).join(" ");
  const moduleNames = modules?.names ?? {};
  const moduleChanges = changedFields(
    Object.fromEntries(Object.keys(moduleNames).map((k) => [k, say(oldModules?.find((m) => m.module === k))])),
    Object.fromEntries([...(modules?.set ?? []).map((m) => [m.module, say(m)]), ...(modules?.cleared ?? []).map((k) => [k, "package"])]), moduleNames);
  const featureChanges = changedFields(
    Object.fromEntries(FEATURES.map((f) => [f, say(oldFeatures?.find((x) => x.feature === f))])),
    Object.fromEntries([...set.map((f) => [f.feature, say(f)]), ...cleared.map((f) => [f, "package"])]), FEATURE_LABEL);
  if (Object.keys(moduleChanges).length) await writeAudit({ schoolId: id.data, actorId: actor.id, action: "school.modules", entity: "school_modules", entityId: id.data, details: moduleChanges });
  if (Object.keys(featureChanges).length) await writeAudit({ schoolId: id.data, actorId: actor.id, action: "school.features", entity: "school_features", entityId: id.data, details: featureChanges });
  revalidatePath("/platform", "layout");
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
  revalidatePath("/platform", "layout");
  return { ok: `${school.name} was deleted.` };
}
