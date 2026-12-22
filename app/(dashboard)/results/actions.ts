"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { processOutbox } from "@/lib/alerts";
import { readSheetRows } from "@/lib/excel";
import { canTeach } from "@/lib/assignments";
import { teachRights } from "@/lib/teach-server";
import {
  HEAD_TITLES, MAX_COMMENT, gradesSchema, parseScore, partKey, partsSchema, scoreRowsFromSheet, traitsSchema, type Scores,
} from "@/lib/results";
import {
  ensureSheet, getSheet, notifyResults, publishClass, refreshSheetParts, resultSettings, saveReports, saveResultSettings,
  saveScores, setSheetStatus, sheetRoster, todayIn, unpublishClass, updateClassRow, classRow, type TermRow,
} from "@/lib/results-server";
import type { ActionState } from "@/components/forms/field";

async function ctx() {
  const user = await requireSchoolArea("results");
  await requireFeature(user.schoolId, "results");
  const db = createAdminClient();
  const rights = await teachRights(db, user);
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).single();
  return { user, db, rights, admin: isAdminRole(user.role), today: todayIn(school?.timezone ?? "Africa/Lagos") };
}

const NOT_YOURS = { errors: { _form: "You can only do this for the classes and subjects you teach." } };
const ADMINS_ONLY = { errors: { _form: "Only the school's admins can do this." } };
const ids = z.object({ term_id: z.uuid(), class_id: z.uuid() });

async function termOf(db: ReturnType<typeof createAdminClient>, schoolId: string, termId: string): Promise<TermRow | null> {
  const { data } = await db.from("academic_terms").select("id, name, starts_on, ends_on").eq("id", termId).eq("school_id", schoolId).maybeSingle();
  return (data as TermRow) ?? null;
}
async function classIn(db: ReturnType<typeof createAdminClient>, schoolId: string, classId: string) {
  const { data } = await db.from("classes").select("id").eq("id", classId).eq("school_id", schoolId).maybeSingle();
  return !!data;
}
const fullClass = (r: Awaited<ReturnType<typeof ctx>>["rights"], classId: string) => r.admin || r.ownClasses.has(classId);

// ------------------------------------------------------------------ settings

export async function saveSettingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db, admin } = await ctx();
  if (!admin) return ADMINS_ONLY;
  let rawParts: unknown, rawGrades: unknown;
  try { rawParts = JSON.parse(String(fd.get("parts") ?? "[]")); rawGrades = JSON.parse(String(fd.get("grades") ?? "[]")); } catch { return { errors: { _form: "Invalid request." } }; }
  const named = z.array(z.object({ name: z.string(), max: z.coerce.number(), key: z.string().optional() })).safeParse(rawParts);
  if (!named.success) return { errors: { parts: "Check the score parts." } };
  // Keys stay the same for parts that kept their key; new parts get one from their name.
  const used = new Set(named.data.map((p) => p.key).filter((k): k is string => !!k && /^[a-z0-9_]{1,12}$/.test(k)));
  const parts = partsSchema.safeParse(named.data.map((p) => ({ name: p.name, max: p.max, key: p.key && /^[a-z0-9_]{1,12}$/.test(p.key) ? p.key : partKey(p.name, used) })));
  if (!parts.success) return { errors: { parts: parts.error.issues[0]?.message ?? "Check the score parts." } };
  const grades = gradesSchema.safeParse(rawGrades);
  if (!grades.success) return { errors: { grades: grades.error.issues[0]?.message ?? "Check the grades." } };
  const traits = traitsSchema.safeParse(String(fd.get("traits") ?? "").split("\n").map((t) => t.trim()).filter(Boolean));
  if (!traits.success) return { errors: { traits: traits.error.issues[0]?.message ?? "Check the ratings." } };
  const headTitle = String(fd.get("head_title") ?? "");
  if (!(HEAD_TITLES as readonly string[]).includes(headTitle)) return { errors: { head_title: "Choose a title." } };
  const ok = await saveResultSettings(db, user.schoolId, user.id, {
    parts: parts.data, grades: grades.data, traits: traits.data, headTitle,
    showPosition: fd.get("show_position") === "on", holdForFees: fd.get("hold_for_fees") === "on", traitsOn: fd.get("traits_on") === "on",
  });
  if (!ok) return { errors: { _form: "Couldn't save the settings. Try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "results.settings", entity: "result_settings", entityId: user.schoolId, details: {} });
  revalidatePath("/results");
  return { ok: "Settings saved. New score sheets use these parts; published cards keep theirs." };
}

// ------------------------------------------------------------------ score sheets

const sheetIds = z.object({ term_id: z.uuid(), class_id: z.uuid(), subject_id: z.uuid() });

async function sheetContext(fd: FormData) {
  const c = await ctx();
  const p = sheetIds.safeParse({ term_id: fd.get("term_id"), class_id: fd.get("class_id"), subject_id: fd.get("subject_id") });
  if (!p.success) return { c, error: { errors: { _form: "Invalid request." } } as ActionState };
  if (!canTeach(c.rights, p.data.class_id, p.data.subject_id)) return { c, error: NOT_YOURS };
  const [term, cls, { data: subj }] = await Promise.all([
    termOf(c.db, c.user.schoolId, p.data.term_id), classIn(c.db, c.user.schoolId, p.data.class_id),
    c.db.from("subjects").select("id").eq("id", p.data.subject_id).eq("school_id", c.user.schoolId).maybeSingle(),
  ]);
  if (!term || !cls || !subj) return { c, error: NOT_YOURS };
  return { c, ids: p.data, term };
}

export async function saveSheetAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await sheetContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v } = s;
  if (!(await checkRateLimitShared(`results-save:${c.user.id}`, { max: 200, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many saves in an hour. Please wait a little." } };
  let raw: Record<string, Record<string, string>>;
  try { raw = JSON.parse(String(fd.get("scores") ?? "{}")); } catch { return { errors: { _form: "Invalid request." } }; }
  const base = await ensureSheet(c.db, { schoolId: c.user.schoolId, termId: v.term_id, classId: v.class_id, subjectId: v.subject_id, staffId: c.rights.staffId });
  if (!base) return { errors: { _form: "This class's results are published, so scores are locked." } };
  const sheet = await refreshSheetParts(c.db, base);
  if (sheet.status !== "draft") return { errors: { _form: "This sheet was submitted, so it's locked. Ask the class teacher or an admin to send it back." } };
  const roster = await sheetRoster(c.db, sheet);
  const allowed = new Set(roster.students.map((x) => x.id));
  const updates: { studentId: string; scores: Scores }[] = [];
  for (const [studentId, row] of Object.entries(raw ?? {})) {
    if (!allowed.has(studentId) || typeof row !== "object" || !row) continue;
    const scores: Scores = {};
    for (const p of sheet.parts) {
      const r = parseScore(String(row[p.key] ?? ""), p.max);
      if (!r.ok) {
        const who = roster.students.find((x) => x.id === studentId);
        return { errors: { _form: `${who ? `${who.name}, ` : ""}${p.name}: ${r.error}` } };
      }
      if (r.value != null) scores[p.key] = r.value;
    }
    updates.push({ studentId, scores });
  }
  const saved = await saveScores(c.db, sheet, c.user.id, updates, allowed);
  if (!saved.ok) return { errors: { _form: saved.error } };
  const submit = fd.get("intent") === "submit";
  if (submit) {
    const r = await setSheetStatus(c.db, sheet, "submitted", c.user.id);
    if (!r.ok) return { errors: { _form: r.error } };
    await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "results.sheet_submit", entity: "result_sheets", entityId: sheet.id, details: {} });
  }
  revalidatePath("/results");
  return { ok: submit ? "Submitted. The sheet is locked; the class teacher can send it back if something needs changing." : "Scores saved." };
}

export async function reopenSheetAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await sheetContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v } = s;
  if (!fullClass(c.rights, v.class_id)) return { errors: { _form: "Only the class teacher or an admin can send a sheet back." } };
  const sheet = await getSheet(c.db, c.user.schoolId, v.term_id, v.class_id, v.subject_id);
  if (!sheet) return { errors: { _form: "No sheet yet." } };
  const r = await setSheetStatus(c.db, sheet, "draft", c.user.id);
  if (!r.ok) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "results.sheet_reopen", entity: "result_sheets", entityId: sheet.id, details: {} });
  revalidatePath("/results");
  return { ok: "Sent back. The subject teacher can change the scores again." };
}

export async function importScoresAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await sheetContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v } = s;
  const file = fd.get("file");
  if (!(file instanceof File) || !file.size) return { errors: { file: "Choose an Excel file." } };
  if (file.size > 2 * 1024 * 1024) return { errors: { file: "The file is over 2 MB." } };
  if (!(await checkRateLimitShared(`results-import:${c.user.id}`, { max: 30, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many uploads in an hour. Please wait a little." } };
  const read = await readSheetRows(await file.arrayBuffer(), 400);
  if (!read.ok) return { errors: { file: read.error } };
  const base = await ensureSheet(c.db, { schoolId: c.user.schoolId, termId: v.term_id, classId: v.class_id, subjectId: v.subject_id, staffId: c.rights.staffId });
  if (!base) return { errors: { _form: "This class's results are published, so scores are locked." } };
  const sheet = await refreshSheetParts(c.db, base);
  if (sheet.status !== "draft") return { errors: { _form: "This sheet was submitted, so it's locked." } };
  const roster = await sheetRoster(c.db, sheet);
  const { updates, errors } = scoreRowsFromSheet(read.rows, sheet.parts, roster.students);
  if (errors.length) return { errors: { _form: errors.slice(0, 5).join(" ") + (errors.length > 5 ? ` (and ${errors.length - 5} more)` : "") } };
  if (!updates.length) return { errors: { file: "No rows matched a student in this class. Keep the Admission no. column from the template." } };
  // Parts in the file replace the old values; parts not in the file are kept.
  const merged = updates.map((u) => ({ studentId: u.studentId, scores: { ...(roster.scores.get(u.studentId) ?? {}), ...u.scores } }));
  const saved = await saveScores(c.db, sheet, c.user.id, merged, new Set(roster.students.map((x) => x.id)));
  if (!saved.ok) return { errors: { _form: saved.error } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "results.import", entity: "result_sheets", entityId: sheet.id, details: { rows: saved.saved } });
  revalidatePath("/results");
  return { ok: `Scores for ${saved.saved} student${saved.saved === 1 ? "" : "s"} uploaded.` };
}

// ------------------------------------------------------------------ the class

async function classContext(fd: FormData) {
  const c = await ctx();
  const p = ids.safeParse({ term_id: fd.get("term_id"), class_id: fd.get("class_id") });
  if (!p.success) return { c, error: { errors: { _form: "Invalid request." } } as ActionState };
  if (!fullClass(c.rights, p.data.class_id)) return { c, error: { errors: { _form: "Only the class teacher or an admin can do this." } } as ActionState };
  const [term, cls] = await Promise.all([termOf(c.db, c.user.schoolId, p.data.term_id), classIn(c.db, c.user.schoolId, p.data.class_id)]);
  if (!term || !cls) return { c, error: NOT_YOURS };
  return { c, ids: p.data, term };
}

export async function saveCommentsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await classContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v } = s;
  if (!(await checkRateLimitShared(`results-comments:${c.user.id}`, { max: 200, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many saves in an hour. Please wait a little." } };
  let raw: Record<string, { teacher?: string; head?: string; traits?: Record<string, string> }>;
  try { raw = JSON.parse(String(fd.get("rows") ?? "{}")); } catch { return { errors: { _form: "Invalid request." } }; }
  const settings = await resultSettings(c.db, c.user.schoolId);
  const { data: st } = await c.db.from("students").select("id").eq("school_id", c.user.schoolId).eq("class_id", v.class_id);
  const { data: had } = await c.db.from("result_reports").select("student_id").eq("term_id", v.term_id).eq("class_id", v.class_id);
  const allowed = new Set([...(st ?? []), ...(had ?? []).map((h) => ({ id: h.student_id }))].map((x) => x.id as string));
  const rows: { studentId: string; teacher_comment?: string | null; head_comment?: string | null; traits?: Record<string, number> }[] = [];
  for (const [studentId, r] of Object.entries(raw ?? {})) {
    if (!allowed.has(studentId) || !r || typeof r !== "object") continue;
    const row: (typeof rows)[number] = { studentId };
    if (typeof r.teacher === "string") {
      if (r.teacher.length > MAX_COMMENT) return { errors: { _form: `Comments are at most ${MAX_COMMENT} characters.` } };
      row.teacher_comment = r.teacher.trim() || null;
    }
    if (typeof r.head === "string" && c.admin) {
      if (r.head.length > MAX_COMMENT) return { errors: { _form: `Comments are at most ${MAX_COMMENT} characters.` } };
      row.head_comment = r.head.trim() || null;
    }
    if (r.traits && settings.traitsOn) {
      const t: Record<string, number> = {};
      for (const name of settings.traits) {
        const n = Number(r.traits[name]);
        if (Number.isInteger(n) && n >= 1 && n <= 5) t[name] = n;
      }
      row.traits = t;
    }
    rows.push(row);
  }
  const saved = await saveReports(c.db, { schoolId: c.user.schoolId, termId: v.term_id, classId: v.class_id, userId: c.user.id, rows, allowed });
  if (!saved.ok) return { errors: { _form: saved.error } };
  revalidatePath(`/results/class/${v.class_id}`);
  return { ok: "Comments saved." };
}

export async function saveClassInfoAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await classContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v } = s;
  if (!c.admin) return ADMINS_ONLY;
  const head = String(fd.get("head_comment") ?? "").trim();
  const next = String(fd.get("next_term_on") ?? "").trim();
  if (head.length > MAX_COMMENT) return { errors: { head_comment: `At most ${MAX_COMMENT} characters.` } };
  if (next && !/^\d{4}-\d{2}-\d{2}$/.test(next)) return { errors: { next_term_on: "Choose a date." } };
  const ok = await updateClassRow(c.db, { schoolId: c.user.schoolId, termId: v.term_id, classId: v.class_id, fields: { head_comment: head || null, next_term_on: next || null } });
  if (!ok) return { errors: { _form: "Couldn't save. If the results are published, unpublish them first." } };
  revalidatePath(`/results/class/${v.class_id}`);
  return { ok: "Saved." };
}

export async function markReadyAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await classContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v } = s;
  const back = fd.get("intent") === "reopen";
  const ok = await updateClassRow(c.db, { schoolId: c.user.schoolId, termId: v.term_id, classId: v.class_id, fields: back ? { status: "open", ready_by: null, ready_at: null } : { status: "ready", ready_by: c.user.id, ready_at: new Date().toISOString() } });
  if (!ok) return { errors: { _form: "Couldn't change it. If the results are published, unpublish them first." } };
  if (!back) await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "results.ready", entity: "result_classes", entityId: v.class_id, details: { term: v.term_id } });
  revalidatePath(`/results/class/${v.class_id}`);
  return { ok: back ? "Back to collecting scores." : "Marked ready. An admin can now check and publish the report cards." };
}

export async function publishAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await classContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v, term } = s;
  if (!c.admin) return ADMINS_ONLY;
  const r = await publishClass(c.db, { schoolId: c.user.schoolId, term: term!, classId: v.class_id, userId: c.user.id, today: c.today });
  if (!r.ok) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "results.publish", entity: "result_classes", entityId: v.class_id, details: { term: v.term_id, cards: r.cards } });
  revalidatePath(`/results/class/${v.class_id}`);
  revalidatePath("/results");
  return { ok: `Published ${r.cards} report card${r.cards === 1 ? "" : "s"}. Parents and students can see them now.` };
}

export async function unpublishAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await classContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v } = s;
  if (!c.admin) return ADMINS_ONLY;
  if (!(await unpublishClass(c.db, c.user.schoolId, v.term_id, v.class_id))) return { errors: { _form: "Couldn't unpublish. Try again." } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "results.unpublish", entity: "result_classes", entityId: v.class_id, details: { term: v.term_id } });
  revalidatePath(`/results/class/${v.class_id}`);
  revalidatePath("/results");
  return { ok: "Unpublished. Parents and students no longer see these cards; scores and comments can be changed." };
}

/** Sends "results are ready" to real parents' WhatsApp: only when an admin confirms. */
export async function notifyAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const s = await classContext(fd);
  if (s.error || !s.ids) return s.error!;
  const { c, ids: v, term } = s;
  if (!c.admin) return ADMINS_ONLY;
  const rc = await classRow(c.db, v.term_id, v.class_id);
  if (rc?.status !== "published") return { errors: { _form: "Publish the results first." } };
  if (!(await checkRateLimitShared(`results-notify:${c.user.schoolId}`, { max: 10, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many sends in an hour. Please wait a little." } };
  const r = await notifyResults(c.db, { schoolId: c.user.schoolId, term: term!, classId: v.class_id });
  if (!r.ok) return { errors: { _form: r.error } };
  await writeAudit({ schoolId: c.user.schoolId, actorId: c.user.id, action: "results.notify", entity: "result_classes", entityId: v.class_id, details: { term: v.term_id, messages: r.messages } });
  if (r.messages) await processOutbox(c.db, { schoolId: c.user.schoolId, limit: 20 }).catch((e) => console.error("results notify send", e));
  return { ok: r.messages ? `Sending to ${r.messages} parent${r.messages === 1 ? "" : "s"} on WhatsApp.` : "Every parent here has already been told (or has no WhatsApp number)." };
}
