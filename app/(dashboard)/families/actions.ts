"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { PHOTO_BUCKET, pathInSchool } from "@/lib/photos";
import { childSchema, familySchema, parentSchema, parseFamilyForm, type FamilyInput } from "@/lib/church";
import { fieldErrors, idSchema } from "@/lib/validation";
import { processOutbox } from "@/lib/alerts";
import { runAfter } from "@/lib/background";
import { issuePass } from "@/lib/church-pass-server";
import type { ActionState } from "@/components/forms/field";

type Db = ReturnType<typeof createAdminClient>;

/** A first-time family gets a pass for the day instead of a card, for the first parent on the form. */
async function passFor(db: Db, user: { id: string; schoolId: string; schoolName: string | null }, familyId: string, family: FamilyInput, token?: string | null) {
  if (!family.first_timer) return null;
  const { data: parent } = await db.from("guardians").select("id").eq("family_id", familyId).eq("phone", family.parents[0]!.phone).maybeSingle();
  const pass = parent && (await issuePass(db, { schoolId: user.schoolId, schoolName: user.schoolName ?? "the church", guardianId: parent.id as string, actorId: user.id, token }));
  if (pass) runAfter("church pass message", () => processOutbox(db, { limit: 5, schoolId: user.schoolId }));
  return pass;
}

async function admin() {
  const user = await requireSchoolArea("families");
  await requireFeature(user.schoolId, "church_checkin");
  return { user, db: createAdminClient() };
}
const refresh = () => revalidatePath("/families", "layout");
const fail = (message: string): ActionState => ({ errors: { _form: message } });

/** Which of these numbers already belong to a family here (a parent is registered once): number → family name. */
async function takenNumbers(db: Db, schoolId: string, phones: string[], exceptGuardian?: string) {
  const { data } = await db.from("guardians").select("id, phone, families(family_name)").eq("school_id", schoolId).in("phone", phones);
  return new Map((data ?? []).filter((g) => g.id !== exceptGuardian).map((g) => [g.phone as string, (g.families as unknown as { family_name: string } | null)?.family_name ?? "other"]));
}

async function register(db: Db, o: { schoolId: string; userId: string; family: FamilyInput; source: "desk" | "form"; signupId?: string }): Promise<{ id: string } | { state: ActionState }> {
  const taken = await takenNumbers(db, o.schoolId, o.family.parents.map((p) => p.phone));
  const at = o.family.parents.findIndex((p) => taken.has(p.phone));
  if (at >= 0) {
    const parent = o.family.parents[at]!;
    const message = `This number is already registered with the ${taken.get(parent.phone)} family.`;
    return { state: { errors: o.signupId ? { _form: `${parent.name}: ${message}` } : { [`parents.${at}.phone`]: message } } };
  }
  const { data, error } = await db.rpc("church_register_family", {
    p_school: o.schoolId, p_family: o.family, p_source: o.source, p_actor: o.userId, p_signup: o.signupId ?? null,
  });
  if (error?.message.includes("signup_gone")) return { state: fail("Someone has already answered this form.") };
  if (error?.code === "23505") return { state: fail("One of these numbers is already registered with another family.") };
  if (error || !data) return { state: fail("Could not register the family. Please try again.") };
  await writeAudit({ schoolId: o.schoolId, actorId: o.userId, action: "family.create", entity: "families", entityId: data as string, details: { children: o.family.children.length, parents: o.family.parents.length, from: o.source } });
  refresh();
  return { id: data as string };
}

export async function createFamily(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const parsed = parseFamilyForm(fd.get("family"));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const r = await register(db, { schoolId: user.schoolId, userId: user.id, family: parsed.data, source: "desk" });
  if ("state" in r) return r.state;
  await passFor(db, user, r.id, parsed.data);
  redirect(`/families/${r.id}`);
}

const idForm = z.object({ id: idSchema });

/** Approves a form from the QR poster: the family is registered and the form is removed. */
export async function approveSignup(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idForm.safeParse(Object.fromEntries(fd));
  if (!id.success) return fail("Invalid form.");
  const { data: row } = await db.from("family_signups").select("family, pass_token").eq("id", id.data.id).eq("school_id", user.schoolId).maybeSingle();
  if (!row) return fail("Someone has already answered this form.");
  const parsed = familySchema.safeParse(row.family);
  if (!parsed.success) return fail("These details can't be registered as they are. Register the family at the desk instead.");
  const r = await register(db, { schoolId: user.schoolId, userId: user.id, family: parsed.data, source: "form", signupId: id.data.id });
  if ("state" in r) return r.state;
  const pass = await passFor(db, user, r.id, parsed.data, row.pass_token as string | null);
  return { ok: `The ${parsed.data.family_name} family is registered.${pass ? " Their pass is ready on their phone." : ""}` };
}

/** Makes a parent a new pass for the next service day: for a first-timer, or someone who left their card at home. */
export async function sendPass(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idForm.safeParse(Object.fromEntries(fd));
  if (!id.success) return fail("Invalid parent.");
  const pass = await issuePass(db, { schoolId: user.schoolId, schoolName: user.schoolName ?? "the church", guardianId: id.data.id, actorId: user.id });
  if (!pass) return fail("Could not make a pass for this parent.");
  runAfter("church pass message", () => processOutbox(db, { limit: 5, schoolId: user.schoolId }));
  refresh();
  return { ok: "Pass ready.", data: { link: pass.link, queued: pass.queued } };
}

export async function declineSignup(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idForm.safeParse(Object.fromEntries(fd));
  if (!id.success) return fail("Invalid form.");
  const { data } = await db.from("family_signups").delete().eq("id", id.data.id).eq("school_id", user.schoolId).select("id").maybeSingle();
  if (!data) return fail("Someone has already answered this form.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.signup_decline", entity: "family_signups", entityId: data.id });
  refresh();
  return { ok: "Form removed." };
}

const editSchema = z.object({ id: idSchema, family_name: z.string().trim().min(2, "Enter the family name.").max(80) });

export async function updateFamily(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const parsed = editSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { data, error } = await db.from("families").update({ family_name: parsed.data.family_name, first_timer: fd.get("first_timer") === "on", updated_at: new Date().toISOString() })
    .eq("id", parsed.data.id).eq("school_id", user.schoolId).select("id").maybeSingle();
  if (error || !data) return fail("Could not save the family.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.update", entity: "families", entityId: data.id });
  refresh();
  return { ok: "Saved." };
}

/** One tap on the First-timers page: they know their way around now. They still count as a first-timer who came back. */
export async function markRegular(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idForm.safeParse(Object.fromEntries(fd));
  if (!id.success) return fail("Invalid family.");
  const { data, error } = await db.from("families").update({ first_timer: false, updated_at: new Date().toISOString() }).eq("id", id.data.id).eq("school_id", user.schoolId).select("id").maybeSingle();
  if (error || !data) return fail("Could not save. Please try again.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.regular", entity: "families", entityId: data.id });
  refresh();
  return { ok: "No longer marked as a first-timer." };
}

/** Every photo that goes with a family: the children's, the parents', and collectors who are only for them. */
async function photosOf(db: Db, schoolId: string, familyId: string): Promise<string[]> {
  const { data: kids } = await db.from("students").select("id, photo_url").eq("family_id", familyId).eq("school_id", schoolId);
  const kidIds = new Set((kids ?? []).map((k) => k.id as string));
  const { data: links } = kidIds.size ? await db.from("pickup_people_students").select("person_id").in("student_id", [...kidIds]) : { data: [] };
  const people = [...new Set((links ?? []).map((l) => l.person_id as string))];
  const { data: rows } = people.length ? await db.from("pickup_people").select("photo_url, pickup_people_students(student_id)").in("id", people).not("photo_url", "is", null) : { data: [] };
  const going = (rows ?? []).filter((p) => (p.pickup_people_students as { student_id: string }[]).every((l) => kidIds.has(l.student_id)));
  return [...(kids ?? []), ...going].map((x) => x.photo_url as string | null).filter((p): p is string => !!p && pathInSchool(p, schoolId));
}

export async function deleteFamily(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idForm.safeParse(Object.fromEntries(fd));
  if (!id.success) return fail("Invalid family.");
  const photos = await photosOf(db, user.schoolId, id.data.id);
  const { data, error } = await db.rpc("church_delete_family", { p_school: user.schoolId, p_family: id.data.id });
  if (error?.message.includes("checked_in")) return fail("One of these children is checked in right now. Delete the family after they've been collected.");
  if (error || !data) return fail("Could not delete the family. Please try again.");
  if (photos.length) await db.storage.from(PHOTO_BUCKET).remove(photos);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.delete", entity: "families", entityId: id.data.id });
  refresh();
  return { ok: "The family and their details were deleted." };
}

async function familyHere(db: Db, schoolId: string, raw: unknown): Promise<string | null> {
  const id = idSchema.safeParse(raw);
  if (!id.success) return null;
  const { data } = await db.from("families").select("id").eq("id", id.data).eq("school_id", schoolId).maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

const SAID_YES = "Parent said yes at the welcome desk";

/** Adds a child to a family, or edits one. Unticking the photo permission deletes the photo. */
export async function saveChild(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const family = await familyHere(db, user.schoolId, fd.get("family_id"));
  if (!family) return fail("Family not found.");
  const parsed = childSchema.safeParse({ ...Object.fromEntries(fd), photo_ok: fd.get("photo_ok") === "on" });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const c = parsed.data;

  if (!fd.get("id")) {
    const { data, error } = await db.rpc("church_add_child", { p_family: family, p_child: c, p_consent_note: SAID_YES, p_actor: user.id });
    if (error || !data) return fail("Could not add the child. Please try again.");
    await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.child_add", entity: "students", entityId: data as string });
    refresh();
    return { ok: `${c.first_name} added.` };
  }

  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return fail("Invalid child.");
  const { data: before } = await db.from("students").select("photo_url, consent_at").eq("id", id.data).eq("family_id", family).maybeSingle();
  if (!before) return fail("Child not found.");
  const consent = !c.photo_ok
    ? { consent_at: null, consent_note: null, consent_recorded_by: null, photo_url: null }
    : before.consent_at ? {} : { consent_at: new Date().toISOString(), consent_note: SAID_YES, consent_recorded_by: user.id };
  const { error } = await db.from("students")
    .update({ first_name: c.first_name, last_name: c.last_name, date_of_birth: c.date_of_birth, allergy_note: c.allergy_note, medical_note: c.medical_note, ...consent })
    .eq("id", id.data).eq("family_id", family);
  if (error) return fail("Could not save the child. Please try again.");
  if (!c.photo_ok && before.photo_url && pathInSchool(before.photo_url, user.schoolId)) await db.storage.from(PHOTO_BUCKET).remove([before.photo_url]);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.child_edit", entity: "students", entityId: id.data });
  refresh();
  return { ok: "Saved." };
}

export async function deleteChild(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idForm.safeParse(Object.fromEntries(fd));
  if (!id.success) return fail("Invalid child.");
  const { data: child } = await db.from("students").select("id, family_id, photo_url").eq("id", id.data.id).eq("school_id", user.schoolId).not("family_id", "is", null).maybeSingle();
  if (!child) return fail("Child not found.");
  const { count } = await db.from("students").select("id", { count: "exact", head: true }).eq("family_id", child.family_id);
  if ((count ?? 0) < 2) return fail("This is the family's only child. Delete the family instead.");
  const { error } = await db.rpc("delete_student_records", { p_ids: [child.id] });
  if (error) return fail("Could not delete the child. Please try again.");
  if (child.photo_url && pathInSchool(child.photo_url, user.schoolId)) await db.storage.from(PHOTO_BUCKET).remove([child.photo_url]);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.child_delete", entity: "students", entityId: child.id });
  refresh();
  return { ok: "Child deleted." };
}

/** Adds a parent to a family (with a place for their own family card), or edits one. */
export async function saveParent(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const family = await familyHere(db, user.schoolId, fd.get("family_id"));
  if (!family) return fail("Family not found.");
  const parsed = parentSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const p = parsed.data;
  const id = fd.get("id") ? idSchema.safeParse(fd.get("id")) : null;
  if (id && !id.success) return fail("Invalid parent.");
  const taken = await takenNumbers(db, user.schoolId, [p.phone], id?.data);
  if (taken.has(p.phone)) return { errors: { phone: `This number is already registered with the ${taken.get(p.phone)} family.` } };

  if (!id) {
    const { data, error } = await db.rpc("church_add_parent", { p_family: family, p_name: p.name, p_phone: p.phone, p_relationship: p.relationship });
    if (error || !data) return fail("Could not add the parent. Please try again.");
    await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.parent_add", entity: "guardians", entityId: data as string });
    refresh();
    return { ok: `${p.name} added. Now give them a family card.` };
  }
  const { data, error } = await db.from("guardians").update({ name: p.name, phone: p.phone, relationship: p.relationship }).eq("id", id.data).eq("family_id", family).select("id").maybeSingle();
  if (error?.code === "23505") return { errors: { phone: "This number is already registered with another family." } };
  if (error || !data) return fail("Could not save the parent.");
  // Their family card shows the same name and number.
  const { error: cardErr } = await db.from("pickup_people").update({ name: p.name, phone: p.phone, relationship: p.relationship ?? "Parent", updated_at: new Date().toISOString() }).eq("guardian_id", data.id);
  if (cardErr) return fail("The parent is saved, but their family card still has the old details. Please save again.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.parent_edit", entity: "guardians", entityId: data.id });
  refresh();
  return { ok: "Saved." };
}

export async function removeParent(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idForm.safeParse(Object.fromEntries(fd));
  if (!id.success) return fail("Invalid parent.");
  const { data: person } = await db.from("pickup_people").select("photo_url").eq("guardian_id", id.data.id).eq("school_id", user.schoolId).maybeSingle();
  const { data, error } = await db.rpc("church_remove_parent", { p_school: user.schoolId, p_guardian: id.data.id });
  if (data === "last_parent") return fail("A family needs at least one parent. Add the other parent first.");
  if (error || data !== "removed") return fail("Could not remove this parent.");
  if (person?.photo_url && pathInSchool(person.photo_url, user.schoolId)) await db.storage.from(PHOTO_BUCKET).remove([person.photo_url]);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.parent_remove", entity: "guardians", entityId: id.data.id });
  refresh();
  return { ok: "Parent removed. Their card no longer works." };
}

const posterSchema = z.object({ what: z.enum(["create", "open", "close", "new_link"]) });
const POSTER_DONE = {
  create: "Poster ready. Print it for the welcome desk.", open: "The form is open.", close: "The form is closed.",
  new_link: "New link made. Print the new poster: the old one no longer works.",
};

/** The registration poster: make it, pause its form, or change its link (old posters then stop working). */
export async function changeJoinForm(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const parsed = posterSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fail("Invalid request.");
  const { what } = parsed.data;
  const stamp = { updated_by: user.id, updated_at: new Date().toISOString() };
  const { error } = what === "open" || what === "close"
    ? await db.from("church_settings").update({ join_open: what === "open", ...stamp }).eq("school_id", user.schoolId)
    : await db.from("church_settings").upsert({ school_id: user.schoolId, join_code: randomBytes(12).toString("base64url"), join_open: true, ...stamp },
      { onConflict: "school_id", ignoreDuplicates: what === "create" });
  if (error) return fail("Could not change the form. Please try again.");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "family.form", entity: "church_settings", entityId: user.schoolId, details: { change: what } });
  refresh();
  return { ok: POSTER_DONE[what] };
}
