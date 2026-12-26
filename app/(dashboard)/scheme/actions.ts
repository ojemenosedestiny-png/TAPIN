"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSchoolArea, type SchoolUser } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { fieldErrors } from "@/lib/validation";
import { readSheetGrid } from "@/lib/excel";
import type { ActionState } from "@/components/forms/field";
import {
  MAX_NOTES, MAX_OBJECTIVES, MAX_RESOURCE_BYTES, MAX_WEEKS, cleanLink, parseObjectives, parseSchemeSheet, resourceMime, weeksInTerm, type SheetWeek, type Term,
} from "@/lib/scheme";
import { RESOURCE_BUCKET, canEditScheme, schemeById, schemeRights, touchScheme, weekById, type SchemeRights, type SchemeRow } from "@/lib/scheme-server";

const uuid = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");
const FAIL = { errors: { _form: "Could not save. Please try again." } };

async function requireScheme(): Promise<SchoolUser> {
  const user = await requireSchoolArea("scheme");
  await requireFeature(user.schoolId, "scheme_of_work");
  return user;
}

/** The scheme, if this person may change it. */
async function editable(id: string): Promise<{ user: SchoolUser; db: ReturnType<typeof createAdminClient>; scheme: SchemeRow; rights: SchemeRights } | null> {
  const user = await requireScheme();
  if (!uuid.safeParse(id).success) return null;
  const db = createAdminClient();
  const scheme = await schemeById(db, user.schoolId, id);
  if (!scheme) return null;
  const rights = await schemeRights(db, user);
  return canEditScheme(rights, scheme.class_id, scheme.subject_id) ? { user, db, scheme, rights } : null;
}

const NOT_YOURS = { errors: { _form: "You can only change schemes for the classes and subjects you teach." } };

// ------------------------------------------------------------------ terms (admins)

const termSchema = z.object({
  id: z.union([uuid, z.literal("")]).optional(),
  name: z.string().trim().min(2, "Name the term, e.g. 2026/27 First term.").max(60),
  starts_on: date, ends_on: date,
  break_starts: z.union([date, z.literal("")]), break_ends: z.union([date, z.literal("")]),
}).superRefine((v, ctx) => {
  if (v.ends_on <= v.starts_on) ctx.addIssue({ code: "custom", path: ["ends_on"], message: "The term must end after it starts." });
  else if ((Date.parse(v.ends_on) - Date.parse(v.starts_on)) / 86_400_000 > 150) ctx.addIssue({ code: "custom", path: ["ends_on"], message: "A term can be at most 150 days." });
  if (!!v.break_starts !== !!v.break_ends) ctx.addIssue({ code: "custom", path: ["break_ends"], message: "Give both break dates, or neither." });
  if (v.break_starts && v.break_ends) {
    if (v.break_ends < v.break_starts) ctx.addIssue({ code: "custom", path: ["break_ends"], message: "The break must end after it starts." });
    else if (v.break_starts <= v.starts_on || v.break_ends >= v.ends_on) ctx.addIssue({ code: "custom", path: ["break_starts"], message: "The break must be inside the term." });
  }
});

export async function saveTerm(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireScheme();
  if (!isAdminRole(user.role)) return { errors: { _form: "Only the school's admins can change terms." } };
  const parsed = termSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const v = parsed.data;
  const db = createAdminClient();
  const { data: others } = await db.from("academic_terms").select("id, name, starts_on, ends_on").eq("school_id", user.schoolId);
  const clash = (others ?? []).find((t) => t.id !== v.id && t.starts_on <= v.ends_on && t.ends_on >= v.starts_on);
  if (clash) return { errors: { starts_on: `These dates overlap ${clash.name}.` } };
  const row = { name: v.name, starts_on: v.starts_on, ends_on: v.ends_on, break_starts: v.break_starts || null, break_ends: v.break_ends || null };
  const { data, error } = v.id
    ? await db.from("academic_terms").update(row).eq("id", v.id).eq("school_id", user.schoolId).select("id").maybeSingle()
    : await db.from("academic_terms").insert({ ...row, school_id: user.schoolId, created_by: user.id }).select("id").single();
  if (error?.code === "23505") return { errors: { name: "There's already a term with that name." } };
  if (error || !data) return FAIL;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: v.id ? "term.update" : "term.create", entity: "academic_terms", entityId: data.id, details: row });
  revalidatePath("/scheme", "layout");
  return { ok: v.id ? "Term saved." : "Term added." };
}

export async function deleteTerm(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get("id") ?? "");
  const user = await requireScheme();
  if (!isAdminRole(user.role) || !uuid.safeParse(id).success) return { errors: { _form: "Only the school's admins can change terms." } };
  const db = createAdminClient();
  const { count } = await db.from("schemes").select("id", { count: "exact", head: true }).eq("term_id", id).eq("school_id", user.schoolId);
  if (count) return { errors: { _form: `This term has ${count} scheme${count === 1 ? "" : "s"} of work. Delete them first.` } };
  const { data } = await db.from("academic_terms").delete().eq("id", id).eq("school_id", user.schoolId).select("id").maybeSingle();
  if (!data) return FAIL;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "term.delete", entity: "academic_terms", entityId: id });
  revalidatePath("/scheme", "layout");
  return { ok: "Term deleted." };
}

// ------------------------------------------------------------------ schemes

const startSchema = z.object({ term_id: uuid, class_id: z.uuid({ message: "Pick a class." }), subject_id: z.uuid({ message: "Pick a subject." }) });

export async function startScheme(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireScheme();
  const parsed = startSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const v = parsed.data;
  const db = createAdminClient();
  if (!canEditScheme(await schemeRights(db, user), v.class_id, v.subject_id)) return NOT_YOURS;
  const { data: found } = await db.from("schemes").select("id").eq("term_id", v.term_id).eq("class_id", v.class_id).eq("subject_id", v.subject_id).eq("school_id", user.schoolId).maybeSingle();
  let id = found?.id as string | undefined;
  if (!id) {
    const { data, error } = await db.from("schemes").insert({ school_id: user.schoolId, ...v, updated_by: user.id }).select("id").single();
    if (error || !data) return FAIL;
    id = data.id as string;
    await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "scheme.create", entity: "schemes", entityId: id });
  }
  redirect(`/scheme/${id}`);
}

export async function deleteScheme(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get("id") ?? "");
  const ctx = await editable(id);
  if (!ctx) return NOT_YOURS;
  const { user, db, scheme } = ctx;
  if (scheme.status === "approved" && !ctx.rights.approver) return { errors: { _form: "An approved scheme can only be deleted by an admin or head of department." } };
  const files = await filesOfScheme(db, scheme);
  const { data } = await db.from("schemes").delete().eq("id", id).eq("school_id", user.schoolId).select("id").maybeSingle();
  if (!data) return FAIL;
  if (files.length) await db.storage.from(RESOURCE_BUCKET).remove(files);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "scheme.delete", entity: "schemes", entityId: id });
  revalidatePath("/scheme");
  return { ok: "Scheme deleted." };
}

async function filesOfScheme(db: ReturnType<typeof createAdminClient>, scheme: SchemeRow): Promise<string[]> {
  const { data: weeks } = await db.from("scheme_weeks").select("id").eq("scheme_id", scheme.id);
  const ids = (weeks ?? []).map((w) => w.id as string);
  if (!ids.length) return [];
  const { data } = await db.from("scheme_resources").select("path").in("week_id", ids).eq("kind", "file");
  return (data ?? []).map((r) => r.path as string);
}

/** Send for approval, approve, or back to draft. */
export async function setSchemeStatus(id: string, to: "submitted" | "approved" | "draft"): Promise<ActionState> {
  const ctx = await editable(id);
  if (!ctx) return NOT_YOURS;
  const { user, db, scheme, rights } = ctx;
  if ((to === "approved" || (to === "draft" && scheme.status === "approved")) && !rights.approver) {
    return { errors: { _form: "Only an admin or head of department can approve a scheme." } };
  }
  const now = new Date().toISOString();
  const row = to === "approved"
    ? { status: "approved", approved_at: now, approved_by: user.id }
    : { status: to, approved_at: null, approved_by: null, ...(to === "submitted" ? { submitted_at: now } : {}) };
  const { error } = await db.from("schemes").update({ ...row, updated_by: user.id, updated_at: now }).eq("id", id).eq("school_id", user.schoolId);
  if (error) return FAIL;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: to === "approved" ? "scheme.approve" : to === "submitted" ? "scheme.submit" : "scheme.reopen", entity: "schemes", entityId: id });
  revalidatePath(`/scheme/${id}`);
  revalidatePath("/scheme");
  return { ok: to === "approved" ? "Approved." : to === "submitted" ? "Sent for approval." : "Back to draft." };
}

// ------------------------------------------------------------------ weeks

const weekSchema = z.object({
  scheme_id: uuid,
  week_no: z.coerce.number().int().min(1).max(MAX_WEEKS),
  topic: z.string().trim().min(2, "Give the week a topic.").max(200, "Keep the topic under 200 characters."),
  objectives: z.string().max(4000, "Too many objectives."),
  notes: z.string().max(MAX_NOTES, "The notes are too long."),
});

export async function saveWeek(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = weekSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const v = parsed.data;
  const ctx = await editable(v.scheme_id);
  if (!ctx) return NOT_YOURS;
  const { user, db, scheme, rights } = ctx;
  const { error } = await db.from("scheme_weeks").upsert({
    school_id: user.schoolId, scheme_id: scheme.id, week_no: v.week_no, topic: v.topic.replace(/\s+/g, " "),
    objectives: parseObjectives(v.objectives), notes: v.notes.replace(/\r\n/g, "\n").trim(), updated_by: user.id, updated_at: new Date().toISOString(),
  }, { onConflict: "scheme_id,week_no" });
  if (error) return FAIL;
  await touchScheme(db, scheme, user, rights);
  revalidatePath(`/scheme/${scheme.id}`);
  return { ok: `Week ${v.week_no} saved.` };
}

export async function clearWeek(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const weekId = String(fd.get("id") ?? "");
  const user = await requireScheme();
  if (!uuid.safeParse(weekId).success) return FAIL;
  const db = createAdminClient();
  const week = await weekById(db, user.schoolId, weekId);
  const rights = await schemeRights(db, user);
  if (!week || !canEditScheme(rights, week.scheme.class_id, week.scheme.subject_id)) return NOT_YOURS;
  const { data: files } = await db.from("scheme_resources").select("path").eq("week_id", weekId).eq("kind", "file");
  const { error } = await db.from("scheme_weeks").delete().eq("id", weekId).eq("school_id", user.schoolId);
  if (error) return FAIL;
  const paths = (files ?? []).map((f) => f.path as string);
  if (paths.length) await db.storage.from(RESOURCE_BUCKET).remove(paths);
  await touchScheme(db, week.scheme, user, rights);
  revalidatePath(`/scheme/${week.scheme.id}`);
  return { ok: `Week ${week.week_no} cleared.` };
}

// ------------------------------------------------------------------ resources

async function editableWeek(weekId: string) {
  const user = await requireScheme();
  if (!uuid.safeParse(weekId).success) return null;
  const db = createAdminClient();
  const week = await weekById(db, user.schoolId, weekId);
  if (!week) return null;
  const rights = await schemeRights(db, user);
  return canEditScheme(rights, week.scheme.class_id, week.scheme.subject_id) ? { user, db, week, rights } : null;
}

async function resourceCount(db: ReturnType<typeof createAdminClient>, weekId: string): Promise<number> {
  const { count } = await db.from("scheme_resources").select("id", { count: "exact", head: true }).eq("week_id", weekId);
  return count ?? 0;
}
const MAX_RESOURCES = 15;

const linkSchema = z.object({ week_id: uuid, title: z.string().trim().min(1, "Give the link a name.").max(120), url: z.string().max(600) });

export async function addLink(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = linkSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const url = cleanLink(parsed.data.url);
  if (!url) return { errors: { url: "Paste a full web address, e.g. https://www.youtube.com/watch?v=…" } };
  const ctx = await editableWeek(parsed.data.week_id);
  if (!ctx) return NOT_YOURS;
  const { user, db, week, rights } = ctx;
  const n = await resourceCount(db, week.id);
  if (n >= MAX_RESOURCES) return { errors: { _form: `A week can hold ${MAX_RESOURCES} files and links.` } };
  const { data, error } = await db.from("scheme_resources").insert({ school_id: user.schoolId, week_id: week.id, kind: "link", title: parsed.data.title, url, sort: n, created_by: user.id }).select("id").single();
  if (error || !data) return FAIL;
  await touchScheme(db, week.scheme, user, rights);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "scheme.resource_add", entity: "scheme_resources", entityId: data.id, details: { kind: "link", week: week.week_no } });
  revalidatePath(`/scheme/${week.scheme.id}`);
  return { ok: "Link added." };
}

/** Step 1 of a file upload: a one-time link the browser sends the file to directly (files can be up to 20 MB). */
export async function startUpload(weekId: string, fileName: string, size: number): Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }> {
  const ctx = await editableWeek(weekId);
  if (!ctx) return { ok: false, error: NOT_YOURS.errors._form };
  const mime = resourceMime(fileName);
  if (!mime) return { ok: false, error: "Upload a PDF, a picture (JPG, PNG, WebP), an MP4 video or an MP3." };
  if (!Number.isFinite(size) || size <= 0 || size > MAX_RESOURCE_BYTES) return { ok: false, error: "Files can be up to 20 MB." };
  if ((await resourceCount(ctx.db, weekId)) >= MAX_RESOURCES) return { ok: false, error: `A week can hold ${MAX_RESOURCES} files and links.` };
  const ext = fileName.toLowerCase().split(".").pop();
  const path = `${ctx.user.schoolId}/${ctx.week.scheme.id}/${weekId}/${randomUUID()}.${ext}`;
  const { data, error } = await ctx.db.storage.from(RESOURCE_BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: "Could not start the upload. Please try again." };
  return { ok: true, path: data.path, token: data.token };
}

/** Step 2: the file arrived; record it. */
export async function finishUpload(weekId: string, path: string, title: string): Promise<ActionState> {
  const ctx = await editableWeek(weekId);
  if (!ctx) return NOT_YOURS;
  const { user, db, week, rights } = ctx;
  if (!path.startsWith(`${user.schoolId}/${week.scheme.id}/${weekId}/`) || path.includes("..")) return FAIL;
  const { data: info, error: infoErr } = await db.storage.from(RESOURCE_BUCKET).info(path);
  if (infoErr || !info) return { errors: { _form: "The file didn't arrive. Please try again." } };
  const name = title.replace(/\s+/g, " ").trim().slice(0, 120) || "File";
  const n = await resourceCount(db, week.id);
  const { data, error } = await db.from("scheme_resources").insert({
    school_id: user.schoolId, week_id: week.id, kind: "file", title: name, path,
    mime: info.contentType ?? resourceMime(path), size_bytes: info.size ?? null, sort: n, created_by: user.id,
  }).select("id").single();
  if (error || !data) {
    await db.storage.from(RESOURCE_BUCKET).remove([path]);
    return FAIL;
  }
  await touchScheme(db, week.scheme, user, rights);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "scheme.resource_add", entity: "scheme_resources", entityId: data.id, details: { kind: "file", week: week.week_no } });
  revalidatePath(`/scheme/${week.scheme.id}`);
  return { ok: "File added." };
}

export async function removeResource(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get("id") ?? "");
  const user = await requireScheme();
  if (!uuid.safeParse(id).success) return FAIL;
  const db = createAdminClient();
  const { data: r } = await db.from("scheme_resources").select("id, week_id, kind, path").eq("id", id).eq("school_id", user.schoolId).maybeSingle();
  if (!r) return FAIL;
  const ctx = await editableWeek(r.week_id as string);
  if (!ctx) return NOT_YOURS;
  const { error } = await db.from("scheme_resources").delete().eq("id", id).eq("school_id", user.schoolId);
  if (error) return FAIL;
  if (r.kind === "file" && r.path) await db.storage.from(RESOURCE_BUCKET).remove([r.path as string]);
  await touchScheme(db, ctx.week.scheme, user, ctx.rights);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "scheme.resource_remove", entity: "scheme_resources", entityId: id, details: { week: ctx.week.week_no } });
  revalidatePath(`/scheme/${ctx.week.scheme.id}`);
  return { ok: "Removed." };
}

// ------------------------------------------------------------------ a whole term from a spreadsheet

export async function importWeeks(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await editable(String(fd.get("scheme_id") ?? ""));
  if (!ctx) return NOT_YOURS;
  const { user, db, scheme, rights } = ctx;
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { errors: { file: "Choose a file." } };
  if (file.size > 2 * 1024 * 1024) return { errors: { file: "Keep the file under 2 MB." } };
  const grid = await readSheetGrid(file);
  if (typeof grid === "string") return { errors: { file: grid } };
  if (grid.length > 60) return { errors: { file: "That's more rows than a term has weeks." } };
  const { data: term } = await db.from("academic_terms").select("starts_on, ends_on, break_starts, break_ends").eq("id", scheme.term_id).single();
  const { weeks, problems } = parseSchemeSheet(grid, term ? weeksInTerm(term as Term) : MAX_WEEKS);
  if (problems.length) return { errors: { file: problems.slice(0, 5).map((p) => `Row ${p.row}: ${p.message}`).join(" ") } };
  if (!weeks.length) return { errors: { file: "No weeks found under the headers." } };
  return writeWeeks({ user, db, scheme, rights }, weeks, fd.get("replace") === "on", "scheme.import");
}

/** Saves imported weeks; weeks that already have a topic are kept unless "replace". */
async function writeWeeks(
  ctx: { user: SchoolUser; db: ReturnType<typeof createAdminClient>; scheme: SchemeRow; rights: SchemeRights },
  weeks: SheetWeek[], replace: boolean, action: string,
): Promise<ActionState> {
  const { user, db, scheme, rights } = ctx;
  const { data: existing } = await db.from("scheme_weeks").select("week_no").eq("scheme_id", scheme.id);
  const taken = new Set((existing ?? []).map((w) => w.week_no as number));
  const todo = replace ? weeks : weeks.filter((w) => !taken.has(w.week_no));
  if (todo.length) {
    const now = new Date().toISOString();
    const { error } = await db.from("scheme_weeks").upsert(
      todo.map((w) => ({ school_id: user.schoolId, scheme_id: scheme.id, ...w, updated_by: user.id, updated_at: now })),
      { onConflict: "scheme_id,week_no" },
    );
    if (error) return FAIL;
    await touchScheme(db, scheme, user, rights);
  }
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action, entity: "schemes", entityId: scheme.id, details: { weeks: todo.length, replace } });
  revalidatePath(`/scheme/${scheme.id}`);
  const skipped = weeks.length - todo.length;
  return { ok: `${todo.length} week${todo.length === 1 ? "" : "s"} ${action === "scheme.import" ? "imported" : "saved"}.${skipped ? ` ${skipped} already had a topic and were kept.` : ""}` };
}

const readWeeksSchema = z.object({
  term_id: uuid, class_id: uuid, subject_id: uuid, replace: z.boolean(),
  weeks: z.array(z.object({
    week_no: z.number().int().min(1).max(MAX_WEEKS),
    topic: z.string().trim().min(2).max(200),
    objectives: z.array(z.string().trim().min(1).max(300)).max(MAX_OBJECTIVES),
    notes: z.string().max(MAX_NOTES),
  })).min(1).max(MAX_WEEKS),
});

/**
 * Saves weeks read from an uploaded document into the scheme for the term, class and subject (made if needed), for
 * people who may edit that scheme. Returns the scheme's id in `ok`'s link.
 */
export async function importReadWeeks(input: z.input<typeof readWeeksSchema>): Promise<ActionState & { schemeId?: string }> {
  const user = await requireScheme();
  const parsed = readWeeksSchema.safeParse(input);
  if (!parsed.success) return FAIL;
  const v = parsed.data;
  const db = createAdminClient();
  const rights = await schemeRights(db, user);
  if (!canEditScheme(rights, v.class_id, v.subject_id)) return NOT_YOURS;
  const [{ data: term }, { data: cls }, { data: subj }] = await Promise.all([
    db.from("academic_terms").select("starts_on, ends_on, break_starts, break_ends").eq("id", v.term_id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("classes").select("id").eq("id", v.class_id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("subjects").select("id").eq("id", v.subject_id).eq("school_id", user.schoolId).maybeSingle(),
  ]);
  if (!term || !cls || !subj) return FAIL;
  const max = weeksInTerm(term as Term);
  if (v.weeks.some((w) => w.week_no > max) || new Set(v.weeks.map((w) => w.week_no)).size !== v.weeks.length) return FAIL;
  const { data: found } = await db.from("schemes").select("id").eq("term_id", v.term_id).eq("class_id", v.class_id).eq("subject_id", v.subject_id).eq("school_id", user.schoolId).maybeSingle();
  let id = found?.id as string | undefined;
  if (!id) {
    const { data, error } = await db.from("schemes").insert({ school_id: user.schoolId, term_id: v.term_id, class_id: v.class_id, subject_id: v.subject_id, updated_by: user.id }).select("id").single();
    if (error || !data) return FAIL;
    id = data.id as string;
    await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "scheme.create", entity: "schemes", entityId: id });
  }
  const scheme = await schemeById(db, user.schoolId, id);
  if (!scheme) return FAIL;
  const r = await writeWeeks({ user, db, scheme, rights }, v.weeks, v.replace, "scheme.read");
  return { ...r, schemeId: id };
}

// ------------------------------------------------------------------ copying

const copySchema = z.object({ source_id: uuid, term_id: uuid, class_id: z.uuid({ message: "Pick a class." }), replace: z.string().optional() });

/**
 * Copies a scheme's weeks, resources and files into the scheme of the same subject for another class or term (made if
 * needed). Weeks the target already has are kept unless "replace" is ticked.
 */
export async function copyScheme(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = copySchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const v = parsed.data;
  const user = await requireScheme();
  const db = createAdminClient();
  const source = await schemeById(db, user.schoolId, v.source_id);
  if (!source) return FAIL;
  const rights = await schemeRights(db, user);
  if (!canEditScheme(rights, v.class_id, source.subject_id)) return NOT_YOURS;
  if (source.term_id === v.term_id && source.class_id === v.class_id) return { errors: { class_id: "That's this scheme." } };
  const { data: term } = await db.from("academic_terms").select("id").eq("id", v.term_id).eq("school_id", user.schoolId).maybeSingle();
  if (!term) return FAIL;

  let { data: target } = await db.from("schemes").select("id, school_id, term_id, class_id, subject_id, status")
    .eq("term_id", v.term_id).eq("class_id", v.class_id).eq("subject_id", source.subject_id).eq("school_id", user.schoolId).maybeSingle();
  if (!target) {
    const made = await db.from("schemes").insert({ school_id: user.schoolId, term_id: v.term_id, class_id: v.class_id, subject_id: source.subject_id, updated_by: user.id })
      .select("id, school_id, term_id, class_id, subject_id, status").single();
    if (made.error || !made.data) return FAIL;
    target = made.data;
  }
  const to = target as SchemeRow;
  const replace = v.replace === "on";

  const [{ data: fromWeeks }, { data: toWeeks }] = await Promise.all([
    db.from("scheme_weeks").select("id, week_no, topic, objectives, notes").eq("scheme_id", source.id).order("week_no"),
    db.from("scheme_weeks").select("id, week_no").eq("scheme_id", to.id),
  ]);
  const existing = new Map((toWeeks ?? []).map((w) => [w.week_no as number, w.id as string]));
  const weeks = (fromWeeks ?? []).filter((w) => replace || !existing.has(w.week_no as number));
  let copied = 0;
  for (const w of weeks) {
    const old = existing.get(w.week_no as number);
    if (old) {
      // Replacing: the old week's files go too.
      const { data: files } = await db.from("scheme_resources").select("path").eq("week_id", old).eq("kind", "file");
      await db.from("scheme_weeks").delete().eq("id", old);
      const paths = (files ?? []).map((f) => f.path as string);
      if (paths.length) await db.storage.from(RESOURCE_BUCKET).remove(paths);
    }
    const { data: nw, error } = await db.from("scheme_weeks").insert({
      school_id: user.schoolId, scheme_id: to.id, week_no: w.week_no, topic: w.topic, objectives: w.objectives, notes: w.notes, updated_by: user.id,
    }).select("id").single();
    if (error || !nw) continue;
    copied++;
    const { data: res } = await db.from("scheme_resources").select("kind, title, url, path, mime, size_bytes, sort").eq("week_id", w.id).order("sort");
    for (const r of res ?? []) {
      let path: string | null = null;
      if (r.kind === "file") {
        path = `${user.schoolId}/${to.id}/${nw.id}/${randomUUID()}.${String(r.path).split(".").pop()}`;
        const { error: cpErr } = await db.storage.from(RESOURCE_BUCKET).copy(r.path as string, path);
        if (cpErr) continue;
      }
      await db.from("scheme_resources").insert({ school_id: user.schoolId, week_id: nw.id, kind: r.kind, title: r.title, url: r.url, path, mime: r.mime, size_bytes: r.size_bytes, sort: r.sort, created_by: user.id });
    }
  }
  await touchScheme(db, to, user, rights);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "scheme.copy", entity: "schemes", entityId: to.id, details: { from: source.id, weeks: copied, replace } });
  revalidatePath("/scheme", "layout");
  return { ok: `${copied} week${copied === 1 ? "" : "s"} copied.`, data: { id: to.id } };
}
