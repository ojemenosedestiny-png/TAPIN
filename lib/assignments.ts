/**
 * Assignments and the teacher and student portals: the rules that need no database (forms, files, states, the class
 * report's sums). The server parts are in lib/assignments-server.ts and lib/teach-server.ts.
 */
import { z } from "zod";

export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const ASSIGNMENT_BUCKET = "assignments";

const MIME: Record<string, string> = {
  pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", txt: "text/plain",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
export const FILE_HINT = "Upload a PDF, a picture (JPG, PNG, WebP), a Word, PowerPoint or Excel file, or a text file. Up to 20 MB.";
export const FILE_ACCEPT = Object.keys(MIME).map((e) => `.${e}`).join(",");

/** The file's type from its name, or null if it isn't one we take. */
export function assignmentMime(name: string): string | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return MIME[ext] ?? null;
}

/** A file name safe to show and store: no folders, no odd characters, at most 160 characters. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  return base.replace(/[^\p{L}\p{N} ._()-]/gu, "").replace(/\s+/g, " ").trim().slice(-160) || "File";
}

const uuid = z.uuid();
const optionalText = (max: number, msg: string) => z.string().trim().max(max, msg).transform((v) => v || null);

export const assignmentSchema = z.object({
  class_id: uuid,
  subject_id: z.uuid("Choose a subject."),
  title: z.string().trim().min(2, "Give it a title.").max(120, "Keep the title under 120 characters."),
  instructions: optionalText(4000, "Keep the instructions under 4,000 characters."),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date it's due."),
  due_time: z.string().regex(/^\d{2}:\d{2}$/, "Choose the time it's due."),
  max_mark: z.string().trim().transform((v, ctx) => {
    if (!v) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 1000) { ctx.addIssue({ code: "custom", message: "Marks out of a whole number from 1 to 1000, or leave it empty." }); return z.NEVER; }
    return n;
  }),
});

export const handInSchema = z.object({
  body: optionalText(4000, "Keep your answer under 4,000 characters."),
});

/** A mark for one hand-in. maxMark null: a comment only (no mark). */
export function markSchema(maxMark: number | null) {
  return z.object({
    submission_id: uuid,
    mark: z.string().trim().transform((v, ctx) => {
      if (!v) return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || (maxMark != null && n > maxMark) || Math.round(n * 100) !== n * 100) {
        ctx.addIssue({ code: "custom", message: maxMark != null ? `Give a mark from 0 to ${maxMark}.` : "Give a mark of 0 or more." });
        return z.NEVER;
      }
      return n;
    }),
    feedback: optionalText(1000, "Keep the comment under 1,000 characters."),
  }).refine((v) => v.mark != null || v.feedback != null, { message: "Give a mark or a comment.", path: ["mark"] });
}

export type AssignmentState = "open" | "overdue" | "handed_in" | "late" | "marked";

/** Where one student is with one assignment. */
export function assignmentState(dueAt: string, sub: { submitted_at: string; marked_at: string | null } | null, now = new Date()): AssignmentState {
  if (sub?.marked_at) return "marked";
  if (sub) return new Date(sub.submitted_at) > new Date(dueAt) ? "late" : "handed_in";
  return new Date(dueAt) < now ? "overdue" : "open";
}

export const STATE_LABEL: Record<AssignmentState, string> = {
  open: "To do", overdue: "Overdue", handed_in: "Handed in", late: "Handed in late", marked: "Marked",
};

export const STATE_TONE: Record<AssignmentState, string> = {
  open: "bg-muted text-muted-foreground", overdue: "bg-red-50 text-red-800", handed_in: "bg-sky-50 text-sky-900",
  late: "bg-amber-50 text-amber-900", marked: "bg-emerald-50 text-emerald-800",
};

/** "15/20" or "15", or null when there's no mark. */
export function markText(mark: number | null, max: number | null): string | null {
  if (mark == null) return null;
  const m = Number.isInteger(mark) ? String(mark) : mark.toFixed(1);
  return max != null ? `${m}/${max}` : m;
}

/** Path prefixes: a teacher's files and a student's files, each in their own school's folder. */
export const teacherFilePrefix = (schoolId: string, userId: string) => `${schoolId}/t/${userId}/`;
export const studentFilePrefix = (schoolId: string, studentId: string) => `${schoolId}/s/${studentId}/`;
/** A path the browser sends back is only accepted inside the actor's own folder, as one plain file name. */
export function pathIsUnder(path: string, prefix: string): boolean {
  return path.startsWith(prefix) && !path.includes("..") && /^[A-Za-z0-9-]+\.[a-z]{2,4}$/.test(path.slice(prefix.length));
}

// ------------------------------------------------------------------ who teaches what

export type TeachRights = { admin: boolean; ownClasses: Set<string>; pairs: Set<string> };
/** Admins: everything. A class teacher: every subject of their class. Otherwise the class and subject pairs assigned. */
export function canTeach(r: TeachRights, classId: string, subjectId: string | null): boolean {
  if (r.admin || r.ownClasses.has(classId)) return true;
  return subjectId != null && r.pairs.has(`${classId}:${subjectId}`);
}
/** May see the class at all (any subject of it). */
export function canSeeClass(r: TeachRights, classId: string): boolean {
  if (r.admin || r.ownClasses.has(classId)) return true;
  for (const p of r.pairs) if (p.startsWith(`${classId}:`)) return true;
  return false;
}
/** The subjects a teacher may see in a class: null means every subject. */
export function subjectsIn(r: TeachRights, classId: string): Set<string> | null {
  if (r.admin || r.ownClasses.has(classId)) return null;
  return new Set([...r.pairs].filter((p) => p.startsWith(`${classId}:`)).map((p) => p.split(":")[1]));
}

// ------------------------------------------------------------------ the class report

export type ReportInput = {
  students: { id: string; name: string }[];
  schoolDays: number; // days the gate saw anyone in this class over the period
  present: Map<string, number>; // student -> days tapped in
  quizzes: { student_id: string; score: number; total: number }[];
  assignments: { id: string; max_mark: number | null }[];
  submissions: { assignment_id: string; student_id: string; mark: number | null }[];
};
export type ReportRow = {
  id: string; name: string;
  attendance: number | null; // percent
  quizAverage: number | null; // percent
  quizzes: number;
  handedIn: number; set: number;
  markAverage: number | null; // percent, over marked work with a mark out of N
};

const pct = (n: number) => Math.round(n * 1000) / 10;

/** One row per student; the class's average row is the mean of the students who have a value. */
export function classReport(i: ReportInput): { rows: ReportRow[]; average: Omit<ReportRow, "id" | "name"> } {
  const maxOf = new Map(i.assignments.map((a) => [a.id, a.max_mark]));
  const rows = i.students.map((s): ReportRow => {
    const qs = i.quizzes.filter((q) => q.student_id === s.id && q.total > 0);
    const subs = i.submissions.filter((x) => x.student_id === s.id && maxOf.has(x.assignment_id));
    const marked = subs.filter((x) => x.mark != null && maxOf.get(x.assignment_id) != null);
    return {
      id: s.id, name: s.name,
      attendance: i.schoolDays ? pct(Math.min(1, (i.present.get(s.id) ?? 0) / i.schoolDays)) : null,
      quizAverage: qs.length ? pct(qs.reduce((t, q) => t + q.score / q.total, 0) / qs.length) : null,
      quizzes: qs.length,
      handedIn: subs.length, set: i.assignments.length,
      markAverage: marked.length ? pct(marked.reduce((t, x) => t + (x.mark as number) / (maxOf.get(x.assignment_id) as number), 0) / marked.length) : null,
    };
  });
  const mean = (vals: (number | null)[]) => {
    const v = vals.filter((x): x is number => x != null);
    return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
  };
  return {
    rows,
    average: {
      attendance: mean(rows.map((r) => r.attendance)), quizAverage: mean(rows.map((r) => r.quizAverage)),
      quizzes: rows.reduce((t, r) => t + r.quizzes, 0),
      handedIn: rows.reduce((t, r) => t + r.handedIn, 0), set: i.assignments.length * rows.length,
      markAverage: mean(rows.map((r) => r.markAverage)),
    },
  };
}

/** The tabs of the student's page, in order. */
export const STUDENT_TABS = ["today", "timetable", "lessons", "assignments", "tests", "results"] as const;
export type StudentTab = (typeof STUDENT_TABS)[number];
export const isStudentTab = (v: unknown): v is StudentTab => typeof v === "string" && (STUDENT_TABS as readonly string[]).includes(v);
