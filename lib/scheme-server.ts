/**
 * The scheme of work on the server: who may change which scheme, file links, and todays_lesson().
 * Writes go through the service role after these checks; reads in pages go through row-level security.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAdminRole } from "@/lib/auth/roles";
import type { SchoolUser } from "@/lib/auth/session";
import type { Coverage, SchemeStatus } from "@/lib/scheme";

type Db = SupabaseClient;

export const RESOURCE_BUCKET = "lesson-resources";

/**
 * What a signed-in person may do with schemes in their school.
 *  * approver: admins, the Director and heads of department. They edit every scheme and approve them.
 *  * Teachers edit the schemes of the classes and subjects they are assigned to teach (Lessons → Setup), and every
 *    subject of a class they are the class teacher of (one teacher for all subjects, as in primary classes).
 */
export type SchemeRights = { approver: boolean; pairs: Set<string>; ownClasses: Set<string> };

export async function schemeRights(db: Db, user: SchoolUser): Promise<SchemeRights> {
  if (isAdminRole(user.role)) return { approver: true, pairs: new Set(), ownClasses: new Set() };
  if (user.role !== "teacher") return { approver: false, pairs: new Set(), ownClasses: new Set() };
  const [{ data: member }, { data: me }, { data: classes }] = await Promise.all([
    db.from("school_members").select("title").eq("user_id", user.id).eq("school_id", user.schoolId).eq("role", "teacher").maybeSingle(),
    db.from("users").select("staff_id").eq("id", user.id).maybeSingle(),
    db.from("classes").select("id").eq("school_id", user.schoolId).eq("class_teacher_id", user.id),
  ]);
  const ownClasses = new Set((classes ?? []).map((c) => c.id as string));
  if (member?.title === "head_of_department") return { approver: true, pairs: new Set(), ownClasses };
  let pairs = new Set<string>();
  if (me?.staff_id) {
    const { data } = await db.from("teacher_assignments").select("class_id, subject_id").eq("school_id", user.schoolId).eq("staff_id", me.staff_id);
    pairs = new Set((data ?? []).map((a) => `${a.class_id}:${a.subject_id}`));
  }
  return { approver: false, pairs, ownClasses };
}

export function canEditScheme(r: SchemeRights, classId: string, subjectId: string): boolean {
  return r.approver || r.ownClasses.has(classId) || r.pairs.has(`${classId}:${subjectId}`);
}

export type SchemeRow = { id: string; school_id: string; term_id: string; class_id: string; subject_id: string; status: SchemeStatus };

/** One scheme of this school, or null. */
export async function schemeById(db: Db, schoolId: string, id: string): Promise<SchemeRow | null> {
  const { data } = await db.from("schemes").select("id, school_id, term_id, class_id, subject_id, status").eq("id", id).eq("school_id", schoolId).maybeSingle();
  return (data as SchemeRow | null) ?? null;
}

/** A week of this school with its scheme, or null. */
export async function weekById(db: Db, schoolId: string, weekId: string): Promise<{ id: string; week_no: number; scheme: SchemeRow } | null> {
  const { data } = await db.from("scheme_weeks").select("id, week_no, scheme_id").eq("id", weekId).eq("school_id", schoolId).maybeSingle();
  if (!data) return null;
  const scheme = await schemeById(db, schoolId, data.scheme_id as string);
  return scheme ? { id: data.id as string, week_no: data.week_no as number, scheme } : null;
}

/** A change by someone who can't approve sends an approved scheme back for approval. Marks who changed it last. */
export async function touchScheme(db: Db, scheme: SchemeRow, user: SchoolUser, rights: SchemeRights): Promise<void> {
  const back = scheme.status === "approved" && !rights.approver;
  await db.from("schemes").update({
    updated_by: user.id, updated_at: new Date().toISOString(),
    ...(back ? { status: "submitted", approved_at: null, approved_by: null, submitted_at: new Date().toISOString() } : {}),
  }).eq("id", scheme.id).eq("school_id", scheme.school_id);
}

/** Short-lived links to open a week's files (10 minutes). Paths outside the school's folder get no link. */
export async function resourceLinks(db: Db, schoolId: string, paths: string[]): Promise<Map<string, string>> {
  const mine = [...new Set(paths.filter((p) => p.startsWith(`${schoolId}/`)))];
  const out = new Map<string, string>();
  if (!mine.length) return out;
  const { data } = await db.storage.from(RESOURCE_BUCKET).createSignedUrls(mine, 600);
  for (const row of data ?? []) if (row.path && row.signedUrl) out.set(row.path, row.signedUrl);
  return out;
}

export type TodaysLesson = {
  reason: "off" | "no_term" | "break" | "no_scheme" | "no_week" | null;
  date: string;
  term_id?: string; term_name?: string; week_no?: number;
  scheme_id?: string; status?: SchemeStatus;
  week_id?: string | null; lesson_week_no?: number | null; carried_forward?: boolean;
  topic?: string | null; objectives?: string[]; notes?: string | null;
  resources?: { id: string; kind: "file" | "link"; title: string; url: string | null; path: string | null; mime: string | null }[];
};

/** public.todays_lesson(): the week's lesson for a class and subject (a topic left unfinished comes first). */
export async function todaysLesson(db: Db, classId: string, subjectId: string, date?: string): Promise<TodaysLesson | null> {
  const { data, error } = await db.rpc("todays_lesson", { p_class: classId, p_subject: subjectId, p_date: date ?? null });
  if (error || !data) return null;
  const j = data as TodaysLesson;
  return { ...j, reason: j.reason ?? null };
}

export const COVERAGE_LABEL: Record<Coverage, string> = { full: "Covered fully", partial: "Partly covered", none: "Not covered" };
