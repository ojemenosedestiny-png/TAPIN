/**
 * Assignments on the server, read and written with the service key after the caller's rights are checked here:
 * teachers (lib/teach-server.ts decides which classes and subjects), students (only their own class and hand-ins) and
 * parents (only their own children, read only). Ids only in logs and the History: never a child's name or work.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import {
  ASSIGNMENT_BUCKET, MAX_FILES, MAX_FILE_BYTES, assignmentMime, assignmentState, cleanFileName, pathIsUnder,
  type AssignmentState,
} from "@/lib/assignments";

type Db = SupabaseClient;

export type AssignmentFile = { id: string; name: string; size: number; path: string };
export type AssignmentRow = {
  id: string; class_id: string; subject_id: string; staff_id: string | null; title: string; instructions: string | null;
  due_at: string; max_mark: number | null; created_at: string; subject: string; class_name: string; teacher: string | null;
};
const COLS = "id, class_id, subject_id, staff_id, title, instructions, due_at, max_mark, created_at, subjects(name), classes(name), staff(name)";

function row(r: Record<string, unknown>): AssignmentRow {
  const st = r.staff as { name: string } | null;
  return {
    id: r.id as string, class_id: r.class_id as string, subject_id: r.subject_id as string, staff_id: (r.staff_id as string) ?? null,
    title: r.title as string, instructions: (r.instructions as string) ?? null, due_at: r.due_at as string,
    max_mark: (r.max_mark as number) ?? null, created_at: r.created_at as string,
    subject: (r.subjects as { name: string } | null)?.name ?? "Subject", class_name: (r.classes as { name: string } | null)?.name ?? "Class",
    teacher: st?.name ?? null,
  };
}

export const assignmentsOn = (db: Db, schoolId: string) => schoolHas(db, schoolId, "teacher_portal");

// ------------------------------------------------------------------ files

/** Step 1 of an upload: a one-time link the browser sends the file to directly, inside the actor's own folder. */
export async function startFileUpload(db: Db, prefix: string, name: string, size: number): Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }> {
  const mime = assignmentMime(name);
  if (!mime) return { ok: false, error: "That kind of file can't be added." };
  if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_BYTES) return { ok: false, error: "Files can be up to 20 MB." };
  const ext = name.toLowerCase().split(".").pop();
  const { data, error } = await db.storage.from(ASSIGNMENT_BUCKET).createSignedUploadUrl(`${prefix}${randomUUID()}.${ext}`);
  if (error || !data) return { ok: false, error: "Could not start the upload. Please try again." };
  return { ok: true, path: data.path, token: data.token };
}

export type UploadedFile = { path: string; name: string };
/** Parse the hidden "files" field: [{ path, name }] the browser uploaded. Only paths in the actor's folder count. */
export function parseUploaded(raw: unknown, prefix: string): UploadedFile[] | null {
  if (raw == null || raw === "") return [];
  try {
    const list = JSON.parse(String(raw)) as unknown;
    if (!Array.isArray(list) || list.length > MAX_FILES) return null;
    const out: UploadedFile[] = [];
    for (const f of list) {
      const p = (f as { path?: unknown }).path, n = (f as { name?: unknown }).name;
      if (typeof p !== "string" || typeof n !== "string" || !pathIsUnder(p, prefix)) return null;
      out.push({ path: p, name: cleanFileName(n) });
    }
    return out;
  } catch { return null; }
}

/** Step 2: the files arrived; record them. If one is missing or can't be recorded, none are kept. */
export async function recordFiles(db: Db, o: { schoolId: string; assignmentId: string; submissionId: string | null; files: UploadedFile[] }): Promise<boolean> {
  if (!o.files.length) return true;
  const rows = [];
  for (const f of o.files) {
    const { data: info } = await db.storage.from(ASSIGNMENT_BUCKET).info(f.path);
    if (!info?.size) { await db.storage.from(ASSIGNMENT_BUCKET).remove(o.files.map((x) => x.path)); return false; }
    rows.push({
      school_id: o.schoolId, assignment_id: o.assignmentId, submission_id: o.submissionId, path: f.path, name: f.name,
      size_bytes: info.size, mime: info.contentType ?? assignmentMime(f.path) ?? "application/octet-stream",
    });
  }
  const { error } = await db.from("assignment_files").insert(rows);
  if (error) { await db.storage.from(ASSIGNMENT_BUCKET).remove(o.files.map((x) => x.path)); return false; }
  return true;
}

/** Links to open files, for 5 minutes. Paths outside the school's folder get none. */
export async function fileLinks(db: Db, schoolId: string, paths: string[]): Promise<Map<string, string>> {
  const mine = [...new Set(paths.filter((p) => p.startsWith(`${schoolId}/`)))];
  const out = new Map<string, string>();
  if (!mine.length) return out;
  const { data } = await db.storage.from(ASSIGNMENT_BUCKET).createSignedUrls(mine, 300);
  for (const r of data ?? []) if (r.path && r.signedUrl) out.set(r.path, r.signedUrl);
  return out;
}

async function filesOf(db: Db, col: "assignment_id" | "submission_id", ids: string[], teacherOnly = false): Promise<Map<string, AssignmentFile[]>> {
  const out = new Map<string, AssignmentFile[]>();
  if (!ids.length) return out;
  let q = db.from("assignment_files").select("id, assignment_id, submission_id, path, name, size_bytes").in(col, ids).order("uploaded_at");
  if (teacherOnly) q = q.is("submission_id", null);
  const { data } = await q;
  for (const f of data ?? []) {
    const k = f[col] as string;
    out.set(k, [...(out.get(k) ?? []), { id: f.id as string, name: f.name as string, size: f.size_bytes as number, path: f.path as string }]);
  }
  return out;
}

// ------------------------------------------------------------------ the teacher's side

export async function createAssignment(db: Db, o: {
  schoolId: string; userId: string; staffId: string | null; classId: string; subjectId: string; title: string; instructions: string | null;
  dueAt: Date; maxMark: number | null; files: UploadedFile[];
}): Promise<string | null> {
  const { data, error } = await db.from("assignments").insert({
    school_id: o.schoolId, class_id: o.classId, subject_id: o.subjectId, staff_id: o.staffId, set_by: o.userId,
    title: o.title, instructions: o.instructions, due_at: o.dueAt.toISOString(), max_mark: o.maxMark,
  }).select("id").single();
  if (error || !data) { if (error) console.error("assignment insert", error.code); return null; }
  if (!(await recordFiles(db, { schoolId: o.schoolId, assignmentId: data.id, submissionId: null, files: o.files }))) {
    await db.from("assignments").delete().eq("id", data.id);
    return null;
  }
  return data.id as string;
}

export async function assignmentById(db: Db, schoolId: string, id: string): Promise<AssignmentRow | null> {
  const { data } = await db.from("assignments").select(COLS).eq("id", id).eq("school_id", schoolId).is("removed_at", null).maybeSingle();
  return data ? row(data) : null;
}

export type ClassAssignment = AssignmentRow & { handedIn: number; marked: number };
/** A class's assignments, newest due first; subjects null means every subject. */
export async function classAssignments(db: Db, schoolId: string, classId: string, subjects: Set<string> | null, limit = 50): Promise<ClassAssignment[]> {
  if (subjects && !subjects.size) return [];
  let q = db.from("assignments").select(COLS).eq("school_id", schoolId).eq("class_id", classId).is("removed_at", null).order("due_at", { ascending: false }).limit(limit);
  if (subjects) q = q.in("subject_id", [...subjects]);
  const { data } = await q;
  const list = (data ?? []).map(row);
  if (!list.length) return [];
  const { data: subs } = await db.from("assignment_submissions").select("assignment_id, marked_at").in("assignment_id", list.map((a) => a.id));
  return list.map((a) => {
    const mine = (subs ?? []).filter((s) => s.assignment_id === a.id);
    return { ...a, handedIn: mine.length, marked: mine.filter((s) => s.marked_at).length };
  });
}

export type RosterEntry = {
  studentId: string; name: string; state: AssignmentState;
  submission: { id: string; body: string | null; submitted_at: string; mark: number | null; feedback: string | null; marked_at: string | null; files: AssignmentFile[] } | null;
};
/** One assignment for its teacher: its files, and every student of the class with their hand-in. */
export async function assignmentRoster(db: Db, a: AssignmentRow, schoolId: string, now = new Date()): Promise<{ files: AssignmentFile[]; roster: RosterEntry[] }> {
  const [{ data: students }, { data: subs }, files] = await Promise.all([
    db.from("students").select("id, first_name, last_name").eq("school_id", schoolId).eq("class_id", a.class_id).eq("status", "active").order("first_name").limit(200),
    db.from("assignment_submissions").select("id, student_id, body, submitted_at, mark, feedback, marked_at").eq("assignment_id", a.id),
    filesOf(db, "assignment_id", [a.id], true),
  ]);
  const subFiles = await filesOf(db, "submission_id", (subs ?? []).map((s) => s.id as string));
  const bySt = new Map((subs ?? []).map((s) => [s.student_id as string, s]));
  // Someone who handed in and has since moved class still shows.
  const ids = new Set((students ?? []).map((s) => s.id as string));
  const moved = [...bySt.keys()].filter((id) => !ids.has(id));
  const { data: extra } = moved.length ? await db.from("students").select("id, first_name, last_name").in("id", moved) : { data: [] };
  const roster = [...(students ?? []), ...(extra ?? [])].map((s): RosterEntry => {
    const sub = bySt.get(s.id as string);
    return {
      studentId: s.id as string, name: `${s.first_name} ${s.last_name}`.trim(),
      state: assignmentState(a.due_at, sub ? { submitted_at: sub.submitted_at as string, marked_at: (sub.marked_at as string) ?? null } : null, now),
      submission: sub ? {
        id: sub.id as string, body: (sub.body as string) ?? null, submitted_at: sub.submitted_at as string,
        mark: sub.mark == null ? null : Number(sub.mark), feedback: (sub.feedback as string) ?? null, marked_at: (sub.marked_at as string) ?? null,
        files: subFiles.get(sub.id as string) ?? [],
      } : null,
    };
  });
  return { files: files.get(a.id) ?? [], roster };
}

export async function markSubmission(db: Db, o: { schoolId: string; assignmentId: string; submissionId: string; userId: string; mark: number | null; feedback: string | null }): Promise<boolean> {
  const { data, error } = await db.from("assignment_submissions")
    .update({ mark: o.mark, feedback: o.feedback, marked_by: o.userId, marked_at: new Date().toISOString() })
    .eq("id", o.submissionId).eq("assignment_id", o.assignmentId).eq("school_id", o.schoolId).select("id");
  return !error && (data?.length ?? 0) === 1;
}

/** Taken down by its teacher or an admin: hidden from everyone. Its files are deleted. */
export async function removeAssignment(db: Db, schoolId: string, id: string): Promise<boolean> {
  const { data, error } = await db.from("assignments").update({ removed_at: new Date().toISOString() }).eq("id", id).eq("school_id", schoolId).is("removed_at", null).select("id");
  if (error || !data?.length) return false;
  const { data: files } = await db.from("assignment_files").select("path").eq("assignment_id", id);
  const paths = (files ?? []).map((f) => f.path as string);
  if (paths.length) {
    await db.storage.from(ASSIGNMENT_BUCKET).remove(paths);
    await db.from("assignment_files").delete().eq("assignment_id", id);
  }
  return true;
}

// ------------------------------------------------------------------ a student's side (and their parents', read only)

export type StudentAssignment = AssignmentRow & {
  state: AssignmentState; files: AssignmentFile[];
  submission: { id: string; body: string | null; submitted_at: string; mark: number | null; feedback: string | null; marked_at: string | null; files: AssignmentFile[] } | null;
};
export type AssignmentChild = { id: string; schoolId: string; classId: string | null };

/** The child's class's assignments with their own hand-in, newest due first. Empty when the teacher portal is off. */
export async function childAssignments(db: Db, c: AssignmentChild, o: { limit?: number; withFiles?: boolean; now?: Date; id?: string } = {}): Promise<StudentAssignment[]> {
  if (!c.classId || !(await assignmentsOn(db, c.schoolId))) return [];
  let q = db.from("assignments").select(COLS).eq("school_id", c.schoolId).eq("class_id", c.classId).is("removed_at", null);
  q = o.id ? q.eq("id", o.id) : q.order("due_at", { ascending: false }).limit(o.limit ?? 60);
  const { data } = await q;
  const list = (data ?? []).map(row);
  if (!list.length) return [];
  const { data: subs } = await db.from("assignment_submissions").select("id, assignment_id, body, submitted_at, mark, feedback, marked_at")
    .eq("student_id", c.id).in("assignment_id", list.map((a) => a.id));
  const bySub = new Map((subs ?? []).map((s) => [s.assignment_id as string, s]));
  const [aFiles, sFiles] = o.withFiles
    ? await Promise.all([filesOf(db, "assignment_id", list.map((a) => a.id), true), filesOf(db, "submission_id", (subs ?? []).map((s) => s.id as string))])
    : [new Map<string, AssignmentFile[]>(), new Map<string, AssignmentFile[]>()];
  return list.map((a): StudentAssignment => {
    const s = bySub.get(a.id);
    return {
      ...a, files: aFiles.get(a.id) ?? [],
      state: assignmentState(a.due_at, s ? { submitted_at: s.submitted_at as string, marked_at: (s.marked_at as string) ?? null } : null, o.now),
      submission: s ? {
        id: s.id as string, body: (s.body as string) ?? null, submitted_at: s.submitted_at as string, mark: s.mark == null ? null : Number(s.mark),
        feedback: (s.feedback as string) ?? null, marked_at: (s.marked_at as string) ?? null, files: sFiles.get(s.id as string) ?? [],
      } : null,
    };
  });
}

export type HandInResult = "ok" | "not_found" | "marked" | "empty" | "files" | "error";
/** A student hands in (or hands in again, until it's marked). New files replace the earlier ones. */
export async function handIn(db: Db, c: AssignmentChild, o: { assignmentId: string; body: string | null; files: UploadedFile[]; now?: Date }): Promise<HandInResult> {
  const [a] = await childAssignments(db, c, { id: o.assignmentId, withFiles: true });
  if (!a) return "not_found";
  if (a.submission?.marked_at) return "marked";
  const keepFiles = !o.files.length && (a.submission?.files.length ?? 0) > 0;
  if (!o.body && !o.files.length && !keepFiles) return "empty";
  const at = (o.now ?? new Date()).toISOString();
  let subId = a.submission?.id ?? null;
  if (subId) {
    const { error } = await db.from("assignment_submissions").update({ body: o.body, submitted_at: at }).eq("id", subId).is("marked_at", null);
    if (error) return "error";
  } else {
    const { data, error } = await db.from("assignment_submissions").insert({ school_id: c.schoolId, assignment_id: a.id, student_id: c.id, body: o.body, submitted_at: at }).select("id").single();
    if (error || !data) { if (error) console.error("hand-in insert", error.code); return "error"; }
    subId = data.id as string;
  }
  if (o.files.length) {
    const old = a.submission?.files ?? [];
    if (!(await recordFiles(db, { schoolId: c.schoolId, assignmentId: a.id, submissionId: subId, files: o.files }))) {
      if (!a.submission) await db.from("assignment_submissions").delete().eq("id", subId);
      return "files";
    }
    if (old.length) {
      await db.from("assignment_files").delete().in("id", old.map((f) => f.id));
      await db.storage.from(ASSIGNMENT_BUCKET).remove(old.map((f) => f.path));
    }
  }
  return "ok";
}
