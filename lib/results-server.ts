/**
 * Results on the server, read and written with the service key after the caller's rights are checked by the page or
 * action (lib/teach-server.ts decides which classes and subjects a teacher has). Parents and students only ever get
 * published cards, and not while the school holds results back for unpaid fees. Ids only in logs, never names or scores.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { localDate } from "@/lib/time";
import { SITE_URL } from "@/lib/site";
import type { TeachRights } from "@/lib/assignments";
import { myClasses } from "@/lib/teach-server";
import {
  buildCards, cardColumns, toSettings, type Card, type CardScore, type CardSheet, type ClassStatus, type GradeBand,
  type ResultPart, type ResultSettings, type Scores,
} from "@/lib/results";

type Db = SupabaseClient;
const NONE = "00000000-0000-0000-0000-000000000000";

export const resultsOn = (db: Db, schoolId: string) => schoolHas(db, schoolId, "results");

export async function resultSettings(db: Db, schoolId: string): Promise<ResultSettings> {
  const { data } = await db.from("result_settings").select("*").eq("school_id", schoolId).maybeSingle();
  return toSettings(data);
}

export async function saveResultSettings(db: Db, schoolId: string, userId: string, s: ResultSettings): Promise<boolean> {
  const { error } = await db.from("result_settings").upsert({
    school_id: schoolId, parts: s.parts, grades: s.grades, show_position: s.showPosition, head_title: s.headTitle,
    hold_for_fees: s.holdForFees, traits_on: s.traitsOn, traits: s.traits, updated_by: userId, updated_at: new Date().toISOString(),
  }, { onConflict: "school_id" });
  if (error) console.error("result settings", error.message);
  return !error;
}

// ------------------------------------------------------------------ terms

export type TermRow = { id: string; name: string; starts_on: string; ends_on: string };

export async function resultTerms(db: Db, schoolId: string): Promise<TermRow[]> {
  const { data } = await db.from("academic_terms").select("id, name, starts_on, ends_on").eq("school_id", schoolId).order("starts_on", { ascending: false }).limit(30);
  return (data ?? []) as TermRow[];
}

/** The term asked for, else the one today falls in, else the latest that has started, else the next one. */
export function pickTerm(terms: TermRow[], today: string, wanted?: string | null): TermRow | null {
  return terms.find((t) => t.id === wanted) ?? terms.find((t) => t.starts_on <= today && t.ends_on >= today)
    ?? terms.find((t) => t.starts_on <= today) ?? terms[terms.length - 1] ?? null;
}

// ------------------------------------------------------------------ sheets

export type SheetRow = { id: string; school_id: string; term_id: string; class_id: string; subject_id: string; status: "draft" | "submitted"; parts: ResultPart[]; submitted_at: string | null };
const SHEET_COLS = "id, school_id, term_id, class_id, subject_id, status, parts, submitted_at";

/** The subjects a class takes: from who teaches it, its timetable, and any sheet already started this term. */
export async function classSubjects(db: Db, schoolId: string, classId: string, termId: string | null): Promise<{ id: string; name: string }[]> {
  const [{ data: ta }, { data: slots }, { data: sheets }] = await Promise.all([
    db.from("teacher_assignments").select("subject_id").eq("school_id", schoolId).eq("class_id", classId),
    db.from("timetable_slots").select("subject_id").eq("school_id", schoolId).eq("class_id", classId).not("subject_id", "is", null).limit(500),
    termId ? db.from("result_sheets").select("subject_id").eq("term_id", termId).eq("class_id", classId) : Promise.resolve({ data: [] }),
  ]);
  const ids = [...new Set([...(ta ?? []), ...(slots ?? []), ...((sheets ?? []) as { subject_id: string }[])].map((r) => r.subject_id as string))];
  if (!ids.length) return [];
  const { data } = await db.from("subjects").select("id, name").eq("school_id", schoolId).in("id", ids).order("name");
  return (data ?? []) as { id: string; name: string }[];
}

export type SheetSummary = {
  classId: string; className: string; subjectId: string; subject: string; sheetId: string | null;
  status: "none" | "draft" | "submitted"; entered: number; students: number; classStatus: ClassStatus;
};

/** Every class and subject a teacher fills scores for this term (admins: every class's subjects). */
export async function mySheets(db: Db, schoolId: string, rights: TeachRights, termId: string): Promise<SheetSummary[]> {
  const classes = await myClasses(db, schoolId, rights);
  if (!classes.length) return [];
  const ids = classes.map((c) => c.id);
  const [{ data: sheets }, { data: rcs }, subjLists] = await Promise.all([
    db.from("result_sheets").select("id, class_id, subject_id, status").eq("term_id", termId).in("class_id", ids),
    db.from("result_classes").select("class_id, status").eq("term_id", termId).in("class_id", ids),
    Promise.all(classes.map((c) => (c.subjects === "all" ? classSubjects(db, schoolId, c.id, termId) : Promise.resolve(c.subjects)))),
  ]);
  const sheetIds = (sheets ?? []).map((s) => s.id as string);
  const { data: counts } = sheetIds.length
    ? await db.from("result_scores").select("sheet_id").in("sheet_id", sheetIds).not("total", "is", null).limit(20000)
    : { data: [] };
  const entered = new Map<string, number>();
  for (const c of counts ?? []) entered.set(c.sheet_id as string, (entered.get(c.sheet_id as string) ?? 0) + 1);
  const sheetOf = new Map((sheets ?? []).map((s) => [`${s.class_id}:${s.subject_id}`, s]));
  const rcOf = new Map((rcs ?? []).map((r) => [r.class_id as string, r.status as ClassStatus]));
  const out: SheetSummary[] = [];
  classes.forEach((c, i) => {
    for (const s of subjLists[i]) {
      const sh = sheetOf.get(`${c.id}:${s.id}`);
      out.push({
        classId: c.id, className: c.name, subjectId: s.id, subject: s.name, sheetId: (sh?.id as string) ?? null,
        status: (sh?.status as "draft" | "submitted") ?? "none", entered: sh ? entered.get(sh.id as string) ?? 0 : 0,
        students: c.students, classStatus: rcOf.get(c.id) ?? "open",
      });
    }
  });
  return out;
}

export async function getSheet(db: Db, schoolId: string, termId: string, classId: string, subjectId: string): Promise<SheetRow | null> {
  const { data } = await db.from("result_sheets").select(SHEET_COLS).eq("school_id", schoolId).eq("term_id", termId).eq("class_id", classId).eq("subject_id", subjectId).maybeSingle();
  return (data as SheetRow) ?? null;
}

/** The sheet, started with the school's current parts if there isn't one yet. Null if the class is published. */
export async function ensureSheet(db: Db, o: { schoolId: string; termId: string; classId: string; subjectId: string; staffId: string | null }): Promise<SheetRow | null> {
  const found = await getSheet(db, o.schoolId, o.termId, o.classId, o.subjectId);
  if (found) return found;
  const s = await resultSettings(db, o.schoolId);
  const { data, error } = await db.from("result_sheets").insert({
    school_id: o.schoolId, term_id: o.termId, class_id: o.classId, subject_id: o.subjectId, staff_id: o.staffId, parts: s.parts,
  }).select(SHEET_COLS).single();
  if (error) {
    if (error.code === "23505") return getSheet(db, o.schoolId, o.termId, o.classId, o.subjectId);
    if (!/results_published/.test(error.message)) console.error("result sheet", error.message);
    return null;
  }
  return data as SheetRow;
}

/** A sheet's parts follow the school's settings until anything is entered on it. */
export async function refreshSheetParts(db: Db, sheet: SheetRow): Promise<SheetRow> {
  if (sheet.status !== "draft") return sheet;
  const s = await resultSettings(db, sheet.school_id);
  if (JSON.stringify(s.parts) === JSON.stringify(sheet.parts)) return sheet;
  const { count } = await db.from("result_scores").select("id", { count: "exact", head: true }).eq("sheet_id", sheet.id);
  if (count) return sheet;
  const { data } = await db.from("result_sheets").update({ parts: s.parts }).eq("id", sheet.id).eq("status", "draft").select(SHEET_COLS).maybeSingle();
  return (data as SheetRow) ?? sheet;
}

export type RosterStudent = { id: string; name: string; admission_no: string | null };

/** The class's students now, plus anyone already scored on the sheet who has since moved class. */
export async function sheetRoster(db: Db, sheet: SheetRow): Promise<{ students: RosterStudent[]; scores: Map<string, Scores> }> {
  const [{ data: st }, { data: sc }] = await Promise.all([
    db.from("students").select("id, first_name, last_name, admission_no").eq("school_id", sheet.school_id).eq("class_id", sheet.class_id).eq("status", "active").order("first_name").limit(300),
    db.from("result_scores").select("student_id, scores").eq("sheet_id", sheet.id).limit(1000),
  ]);
  const scores = new Map(((sc ?? []) as { student_id: string; scores: Scores }[]).map((r) => [r.student_id, r.scores ?? {}]));
  const students = ((st ?? []) as { id: string; first_name: string; last_name: string; admission_no: string | null }[])
    .map((s) => ({ id: s.id, name: `${s.first_name} ${s.last_name}`.trim(), admission_no: s.admission_no }));
  const missing = [...scores.keys()].filter((id) => !students.some((s) => s.id === id));
  if (missing.length) {
    const { data: moved } = await db.from("students").select("id, first_name, last_name, admission_no").in("id", missing);
    for (const s of (moved ?? []) as { id: string; first_name: string; last_name: string; admission_no: string | null }[]) {
      students.push({ id: s.id, name: `${s.first_name} ${s.last_name}`.trim(), admission_no: s.admission_no });
    }
  }
  return { students, scores };
}

const scoreError = (m: string) =>
  /sheet_submitted/.test(m) ? "This sheet was submitted, so it's locked. Ask the class teacher or an admin to send it back."
    : /results_published/.test(m) ? "This class's results are published, so scores are locked."
      : /out of range|unknown score part/.test(m) ? "One of the scores is out of range. Check them and try again."
        : /not for a student of this class/.test(m) ? "One of the students isn't in this class."
          : "Couldn't save the scores. Try again.";

/** Saves the rows given (only students on the roster). */
export async function saveScores(db: Db, sheet: SheetRow, userId: string, updates: { studentId: string; scores: Scores }[], allowed: Set<string>): Promise<{ ok: true; saved: number } | { ok: false; error: string }> {
  const rows = updates.filter((u) => allowed.has(u.studentId)).map((u) => ({
    school_id: sheet.school_id, sheet_id: sheet.id, student_id: u.studentId, scores: u.scores, updated_by: userId,
  }));
  if (!rows.length) return { ok: true, saved: 0 };
  const { error } = await db.from("result_scores").upsert(rows, { onConflict: "sheet_id,student_id" });
  if (error) { if (!/sheet_submitted|results_published|out of range/.test(error.message)) console.error("result scores", error.message); return { ok: false, error: scoreError(error.message) }; }
  return { ok: true, saved: rows.length };
}

export async function setSheetStatus(db: Db, sheet: SheetRow, status: "draft" | "submitted", userId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await db.from("result_sheets").update(status === "submitted"
    ? { status, submitted_at: new Date().toISOString(), submitted_by: userId }
    : { status, submitted_at: null, submitted_by: null }).eq("id", sheet.id);
  if (error) return { ok: false, error: scoreError(error.message) };
  return { ok: true };
}

// ------------------------------------------------------------------ attendance

/** Days each student tapped in at the gate, and the days the class was open (anyone in it tapped in), in a range. */
export async function attendanceFor(db: Db, schoolId: string, studentIds: string[], from: string, to: string): Promise<{ present: Map<string, number>; open: number }> {
  const present = new Map<string, number>();
  if (!studentIds.length || to < from) return { present, open: 0 };
  const { data } = await db.from("attendance").select("holder_id, date").eq("school_id", schoolId).eq("holder_type", "student").in("holder_id", studentIds)
    .gte("date", from).lte("date", to).not("sign_in_at", "is", null).limit(40000);
  const days = new Set<string>();
  for (const a of data ?? []) { present.set(a.holder_id as string, (present.get(a.holder_id as string) ?? 0) + 1); days.add(a.date as string); }
  return { present, open: days.size };
}

// ------------------------------------------------------------------ a class's results

export type ClassRow = { id: string; status: ClassStatus; head_comment: string | null; next_term_on: string | null; published_at: string | null; grades: GradeBand[] | null; show_position: boolean | null; head_title: string | null };
export type ReportRow = { student_id: string; teacher_comment: string | null; head_comment: string | null; traits: Record<string, number>; days_present: number | null; days_open: number | null };
export type ClassSheet = CardSheet & { subjectId: string; status: "draft" | "submitted"; entered: number };

export type ClassResults = {
  term: TermRow; classId: string; className: string; rc: ClassRow | null; settings: ResultSettings;
  sheets: ClassSheet[]; missing: { id: string; name: string }[]; students: RosterStudent[];
  reports: Map<string, ReportRow>; cards: Map<string, Card>; attendance: { present: Map<string, number>; open: number };
};

export async function classRow(db: Db, termId: string, classId: string): Promise<ClassRow | null> {
  const { data } = await db.from("result_classes").select("id, status, head_comment, next_term_on, published_at, grades, show_position, head_title").eq("term_id", termId).eq("class_id", classId).maybeSingle();
  return (data as ClassRow) ?? null;
}

export async function classResults(db: Db, schoolId: string, term: TermRow, classId: string, today: string): Promise<ClassResults | null> {
  const { data: cls } = await db.from("classes").select("id, name").eq("id", classId).eq("school_id", schoolId).maybeSingle();
  if (!cls) return null;
  const [rc, settings, { data: sh }, subjects] = await Promise.all([
    classRow(db, term.id, classId), resultSettings(db, schoolId),
    db.from("result_sheets").select("id, subject_id, status, parts, subjects(name)").eq("term_id", term.id).eq("class_id", classId),
    classSubjects(db, schoolId, classId, term.id),
  ]);
  const sheetRows = (sh ?? []) as unknown as { id: string; subject_id: string; status: "draft" | "submitted"; parts: ResultPart[]; subjects: { name: string } | null }[];
  const sheetIds = sheetRows.map((s) => s.id);
  const [{ data: st }, { data: sc }, { data: rp }] = await Promise.all([
    db.from("students").select("id, first_name, last_name, admission_no").eq("school_id", schoolId).eq("class_id", classId).eq("status", "active").order("first_name").limit(300),
    db.from("result_scores").select("sheet_id, student_id, scores, total").in("sheet_id", sheetIds.length ? sheetIds : [NONE]).limit(20000),
    db.from("result_reports").select("student_id, teacher_comment, head_comment, traits, days_present, days_open").eq("term_id", term.id).eq("class_id", classId).limit(1000),
  ]);
  const scores = ((sc ?? []) as { sheet_id: string; student_id: string; scores: Scores; total: number | string | null }[])
    .map((s): CardScore => ({ ...s, total: s.total == null ? null : Number(s.total) }));
  const students: RosterStudent[] = ((st ?? []) as { id: string; first_name: string; last_name: string; admission_no: string | null }[])
    .map((s) => ({ id: s.id, name: `${s.first_name} ${s.last_name}`.trim(), admission_no: s.admission_no }));
  const extra = [...new Set(scores.map((s) => s.student_id))].filter((id) => !students.some((s) => s.id === id));
  const reports = new Map(((rp ?? []) as ReportRow[]).map((r) => [r.student_id, { ...r, traits: r.traits ?? {} }]));
  // Cards for students who moved class after being scored here, when the class is published (their card stays).
  for (const id of [...reports.keys()]) if (!students.some((s) => s.id === id) && !extra.includes(id)) extra.push(id);
  if (extra.length) {
    const { data: moved } = await db.from("students").select("id, first_name, last_name, admission_no").in("id", extra);
    for (const s of (moved ?? []) as { id: string; first_name: string; last_name: string; admission_no: string | null }[]) students.push({ id: s.id, name: `${s.first_name} ${s.last_name}`.trim(), admission_no: s.admission_no });
  }
  const entered = new Map<string, number>();
  for (const s of scores) if (s.total != null) entered.set(s.sheet_id, (entered.get(s.sheet_id) ?? 0) + 1);
  const sheets: ClassSheet[] = sheetRows.map((s) => ({ id: s.id, subjectId: s.subject_id, subject: s.subjects?.name ?? "Subject", parts: s.parts, status: s.status, entered: entered.get(s.id) ?? 0 }))
    .sort((a, b) => a.subject.localeCompare(b.subject));
  const grades = rc?.status === "published" && rc.grades ? rc.grades : settings.grades;
  const cards = buildCards({ students, sheets, scores, grades });
  const attendance = rc?.status === "published"
    ? { present: new Map([...reports.values()].map((r) => [r.student_id, r.days_present ?? 0])), open: Math.max(0, ...[...reports.values()].map((r) => r.days_open ?? 0)) }
    : await attendanceFor(db, schoolId, students.map((s) => s.id), term.starts_on, term.ends_on < today ? term.ends_on : today);
  const missing = subjects.filter((s) => !sheets.some((x) => x.subjectId === s.id));
  return { term, classId, className: cls.name as string, rc, settings, sheets, missing, students, reports, cards, attendance };
}

/** The class's results row, created when first needed. */
export async function ensureClassRow(db: Db, schoolId: string, termId: string, classId: string): Promise<ClassRow | null> {
  const found = await classRow(db, termId, classId);
  if (found) return found;
  const { error } = await db.from("result_classes").insert({ school_id: schoolId, term_id: termId, class_id: classId });
  if (error && error.code !== "23505") { console.error("result class", error.message); return null; }
  return classRow(db, termId, classId);
}

export async function saveReports(db: Db, o: { schoolId: string; termId: string; classId: string; userId: string; rows: { studentId: string; teacher_comment?: string | null; head_comment?: string | null; traits?: Record<string, number> }[]; allowed: Set<string> }): Promise<{ ok: true } | { ok: false; error: string }> {
  const rows = o.rows.filter((r) => o.allowed.has(r.studentId)).map((r) => ({
    school_id: o.schoolId, term_id: o.termId, class_id: o.classId, student_id: r.studentId, updated_by: o.userId,
    ...(r.teacher_comment !== undefined ? { teacher_comment: r.teacher_comment } : {}),
    ...(r.head_comment !== undefined ? { head_comment: r.head_comment } : {}),
    ...(r.traits !== undefined ? { traits: r.traits } : {}),
  }));
  if (!rows.length) return { ok: true };
  // One row at a time keeps columns not sent as they were (a bulk upsert fills missing columns with defaults).
  for (const r of rows) {
    const { data: existing } = await db.from("result_reports").select("id").eq("term_id", o.termId).eq("student_id", r.student_id).maybeSingle();
    const { error } = existing
      ? await db.from("result_reports").update(r).eq("id", existing.id)
      : await db.from("result_reports").insert(r);
    if (error) return { ok: false, error: /results_published/.test(error.message) ? "This class's results are published, so comments are locked." : "Couldn't save the comments. Try again." };
  }
  return { ok: true };
}

export async function updateClassRow(db: Db, o: { schoolId: string; termId: string; classId: string; fields: Partial<{ status: ClassStatus; head_comment: string | null; next_term_on: string | null; ready_by: string | null; ready_at: string | null }> }): Promise<boolean> {
  const rc = await ensureClassRow(db, o.schoolId, o.termId, o.classId);
  if (!rc) return false;
  const { error } = await db.from("result_classes").update({ ...o.fields, updated_at: new Date().toISOString() }).eq("id", rc.id).neq("status", "published");
  if (error) console.error("result class update", error.message);
  return !error;
}

/**
 * Publishes a class: every sheet started must be submitted. Attendance is frozen into each card, and so are the grade
 * scale and options, so later changes to the settings don't rewrite a published card.
 */
export async function publishClass(db: Db, o: { schoolId: string; term: TermRow; classId: string; userId: string; today: string }): Promise<{ ok: true; cards: number } | { ok: false; error: string }> {
  const r = await classResults(db, o.schoolId, o.term, o.classId, o.today);
  if (!r) return { ok: false, error: "Class not found." };
  if (r.rc?.status === "published") return { ok: false, error: "Already published." };
  const drafts = r.sheets.filter((s) => s.status !== "submitted");
  if (!r.sheets.length) return { ok: false, error: "No subject has scores yet." };
  if (drafts.length) return { ok: false, error: `Waiting for ${drafts.map((s) => s.subject).join(", ")} to be submitted.` };
  const withCards = r.students.filter((s) => (r.cards.get(s.id)?.subjects.length ?? 0) > 0);
  if (!withCards.length) return { ok: false, error: "No student has any scores yet." };
  const att = await attendanceFor(db, o.schoolId, withCards.map((s) => s.id), o.term.starts_on, o.term.ends_on < o.today ? o.term.ends_on : o.today);
  for (const s of withCards) {
    const days = { days_present: att.present.get(s.id) ?? 0, days_open: att.open };
    const { data: existing } = await db.from("result_reports").select("id").eq("term_id", o.term.id).eq("student_id", s.id).maybeSingle();
    const { error } = existing
      ? await db.from("result_reports").update({ ...days, updated_by: o.userId }).eq("id", existing.id)
      : await db.from("result_reports").insert({ school_id: o.schoolId, term_id: o.term.id, class_id: o.classId, student_id: s.id, ...days, updated_by: o.userId });
    if (error) { console.error("publish report", error.message); return { ok: false, error: "Couldn't publish. Try again." }; }
  }
  const rc = await ensureClassRow(db, o.schoolId, o.term.id, o.classId);
  if (!rc) return { ok: false, error: "Couldn't publish. Try again." };
  const { error } = await db.from("result_classes").update({
    status: "published", published_at: new Date().toISOString(), published_by: o.userId,
    grades: r.settings.grades, show_position: r.settings.showPosition, head_title: r.settings.headTitle, updated_at: new Date().toISOString(),
  }).eq("id", rc.id);
  if (error) { console.error("publish class", error.message); return { ok: false, error: "Couldn't publish. Try again." }; }
  return { ok: true, cards: withCards.length };
}

export async function unpublishClass(db: Db, schoolId: string, termId: string, classId: string): Promise<boolean> {
  const { error } = await db.from("result_classes").update({ status: "ready", published_at: null, published_by: null, updated_at: new Date().toISOString() })
    .eq("school_id", schoolId).eq("term_id", termId).eq("class_id", classId).eq("status", "published");
  return !error;
}

/** Classes of a term with their status and how many sheets are submitted. */
export async function classesOverview(db: Db, schoolId: string, termId: string, classIds: string[] | null): Promise<{ id: string; name: string; status: ClassStatus; sheets: number; submitted: number; students: number }[]> {
  let cq = db.from("classes").select("id, name").eq("school_id", schoolId).order("name");
  if (classIds) cq = cq.in("id", classIds.length ? classIds : [NONE]);
  const [{ data: classes }, { data: rcs }, { data: sheets }, { data: st }] = await Promise.all([
    cq,
    db.from("result_classes").select("class_id, status").eq("term_id", termId),
    db.from("result_sheets").select("class_id, status").eq("term_id", termId),
    db.from("students").select("class_id").eq("school_id", schoolId).eq("status", "active").not("class_id", "is", null).limit(5000),
  ]);
  const rcOf = new Map((rcs ?? []).map((r) => [r.class_id as string, r.status as ClassStatus]));
  const size = new Map<string, number>();
  for (const s of st ?? []) size.set(s.class_id as string, (size.get(s.class_id as string) ?? 0) + 1);
  return (classes ?? []).map((c) => {
    const mine = (sheets ?? []).filter((s) => s.class_id === c.id);
    return { id: c.id as string, name: c.name as string, status: rcOf.get(c.id as string) ?? "open", sheets: mine.length, submitted: mine.filter((s) => s.status === "submitted").length, students: size.get(c.id as string) ?? 0 };
  });
}

// ------------------------------------------------------------------ the card, as shown and printed

export type CardView = {
  studentId: string; name: string; admissionNo: string | null; className: string; termName: string; termFrom: string; termTo: string;
  card: Card; columns: ResultPart[]; teacherComment: string | null; headComment: string | null; headTitle: string;
  showPosition: boolean; nextTermOn: string | null; traits: { name: string; rating: number | null }[];
  daysPresent: number | null; daysOpen: number | null; published: boolean;
};

export function cardViews(r: ClassResults, onlyStudent?: string): CardView[] {
  const published = r.rc?.status === "published";
  const headTitle = published && r.rc?.head_title ? r.rc.head_title : r.settings.headTitle;
  const showPosition = published && r.rc?.show_position != null ? r.rc.show_position : r.settings.showPosition;
  return r.students.filter((s) => !onlyStudent || s.id === onlyStudent).flatMap((s) => {
    const card = r.cards.get(s.id);
    if (!card || !card.subjects.length) return [];
    const rep = r.reports.get(s.id);
    const traitNames = r.settings.traitsOn ? r.settings.traits : Object.keys(rep?.traits ?? {});
    return [{
      studentId: s.id, name: s.name, admissionNo: s.admission_no, className: r.className, termName: r.term.name, termFrom: r.term.starts_on, termTo: r.term.ends_on,
      card, columns: cardColumns(card.subjects), teacherComment: rep?.teacher_comment ?? null, headComment: rep?.head_comment ?? r.rc?.head_comment ?? null,
      headTitle, showPosition, nextTermOn: r.rc?.next_term_on ?? null,
      traits: traitNames.map((name) => ({ name, rating: rep?.traits?.[name] ?? null })).filter((t) => r.settings.traitsOn || t.rating != null),
      daysPresent: published ? rep?.days_present ?? null : r.attendance.present.get(s.id) ?? 0, daysOpen: published ? rep?.days_open ?? null : r.attendance.open,
      published,
    }];
  });
}

/** Has a bill not fully paid, at a school that holds results back for that. */
export async function resultsHeld(db: Db, schoolId: string, studentId: string): Promise<boolean> {
  const { data: s } = await db.from("result_settings").select("hold_for_fees").eq("school_id", schoolId).maybeSingle();
  if (!s?.hold_for_fees) return false;
  const { data } = await db.from("fee_bills").select("total_kobo, paid_kobo").eq("student_id", studentId).eq("status", "open").limit(20);
  return (data ?? []).some((b) => Number(b.paid_kobo) < Number(b.total_kobo));
}

/**
 * A child's published cards, for their parent or themselves: the terms with a published card, and the chosen one.
 * Null when results are off. held: the school holds results back and a bill isn't fully paid.
 */
export async function childCards(db: Db, child: { id: string; schoolId: string }, o: { termId?: string | null; today: string }): Promise<{ held: boolean; terms: { id: string; name: string }[]; view: CardView | null } | null> {
  if (!(await resultsOn(db, child.schoolId))) return null;
  const { data: reps } = await db.from("result_reports").select("term_id, class_id, academic_terms(name, starts_on)").eq("student_id", child.id).eq("school_id", child.schoolId).limit(60);
  const rows = (reps ?? []) as unknown as { term_id: string; class_id: string; academic_terms: { name: string; starts_on: string } | null }[];
  const { data: pub } = rows.length
    ? await db.from("result_classes").select("term_id, class_id").eq("status", "published").in("term_id", rows.map((r) => r.term_id))
    : { data: [] };
  const isPub = new Set((pub ?? []).map((p) => `${p.term_id}:${p.class_id}`));
  const published = rows.filter((r) => isPub.has(`${r.term_id}:${r.class_id}`)).sort((a, b) => (b.academic_terms?.starts_on ?? "").localeCompare(a.academic_terms?.starts_on ?? ""));
  const terms = published.map((r) => ({ id: r.term_id, name: r.academic_terms?.name ?? "Term" }));
  if (!published.length) return { held: false, terms, view: null };
  if (await resultsHeld(db, child.schoolId, child.id)) return { held: true, terms: [], view: null };
  const chosen = published.find((r) => r.term_id === o.termId) ?? published[0];
  const { data: term } = await db.from("academic_terms").select("id, name, starts_on, ends_on").eq("id", chosen.term_id).single();
  const r = await classResults(db, child.schoolId, term as TermRow, chosen.class_id, o.today);
  if (!r || r.rc?.status !== "published") return { held: false, terms, view: null };
  return { held: false, terms, view: cardViews(r, child.id)[0] ?? null };
}

// ------------------------------------------------------------------ telling parents

export function resultsText(m: { child: string; term: string; school: string; url: string }): string {
  return `${m.child}'s ${m.term} report card from ${m.school} is ready. See it in the parent portal: ${m.url}`;
}

/** "Results are ready" to the parents of each child with a card in a published class. Pressing again sends nothing new. */
export async function notifyResults(db: Db, o: { schoolId: string; term: TermRow; classId: string }): Promise<{ ok: true; messages: number } | { ok: false; error: string }> {
  const rc = await classRow(db, o.term.id, o.classId);
  if (rc?.status !== "published") return { ok: false, error: "Publish the results first." };
  const [{ data: school }, { data: reps }] = await Promise.all([
    db.from("schools").select("name").eq("id", o.schoolId).single(),
    db.from("result_reports").select("student_id, students(first_name)").eq("term_id", o.term.id).eq("class_id", o.classId).limit(1000),
  ]);
  const url = `${SITE_URL}/parent`;
  const rows: Record<string, unknown>[] = [];
  const list = (reps ?? []) as unknown as { student_id: string; students: { first_name: string } | null }[];
  const ids = list.map((r) => r.student_id);
  const { data: links } = ids.length ? await db.from("student_guardians").select("student_id, guardians(id, phone)").in("student_id", ids) : { data: [] };
  for (const r of list) {
    if (await resultsHeld(db, o.schoolId, r.student_id)) continue;
    const child = r.students?.first_name ?? "Your child";
    for (const l of (links ?? []) as unknown as { student_id: string; guardians: { id: string; phone: string | null } | null }[]) {
      if (l.student_id !== r.student_id || !l.guardians?.phone) continue;
      rows.push({
        school_id: o.schoolId, student_id: r.student_id, guardian_id: l.guardians.id, phone: l.guardians.phone, type: "results_ready",
        message: resultsText({ child, term: o.term.name, school: school?.name ?? "School", url }),
        vars: { 1: child, 2: o.term.name, 3: school?.name ?? "School", 4: url },
        dedupe_key: `results_ready:${o.term.id}:${r.student_id}:${l.guardians.id}`,
      });
    }
  }
  if (!rows.length) return { ok: true, messages: 0 };
  const { data, error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("id");
  if (error) { console.error("results notify", error.message); return { ok: false, error: "Couldn't queue the messages. Try again." }; }
  return { ok: true, messages: (data ?? []).length };
}

export const todayIn = (tz: string) => localDate(new Date(), tz);
