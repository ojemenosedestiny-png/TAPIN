/**
 * Computer-based tests: the test form, questions, Excel question rows and timing. Pure (no database).
 * The database picks each student's questions, keeps their answers and marks them; this only shapes what goes in and out.
 */
import { z } from "zod";

export const CBT_BUCKET = "cbt";
export const CBT_IMAGE_BYTES = 3 * 1024 * 1024;
export const CBT_IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const MAX_QUESTIONS = 200;
export const MAX_OPTIONS = 6;
export const LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

const dateRe = /^\d{4}-\d{2}-\d{2}$/, timeRe = /^\d{2}:\d{2}$/;

export const testSchema = z.object({
  class_id: z.uuid("Choose a class."),
  subject_id: z.uuid("Choose a subject."),
  title: z.string().trim().min(2, "Give the test a title.").max(120),
  instructions: z.string().trim().max(2000).transform((v) => v || null),
  minutes: z.coerce.number().int("Use whole minutes.").min(5, "At least 5 minutes.").max(240, "At most 4 hours."),
  open_date: z.string().regex(dateRe, "Choose the day it opens."),
  open_time: z.string().regex(timeRe, "Choose the time it opens."),
  close_date: z.string().regex(dateRe, "Choose the day it closes."),
  close_time: z.string().regex(timeRe, "Choose the time it closes."),
  question_count: z.string().trim().transform((v, ctx) => {
    if (!v) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > MAX_QUESTIONS) { ctx.addIssue({ code: "custom", message: `Use a whole number from 1 to ${MAX_QUESTIONS}, or leave it blank for every question.` }); return z.NEVER; }
    return n;
  }),
  show_answers: z.boolean(),
  counts_toward: z.string().trim().transform((v) => v || null).pipe(z.string().regex(/^[a-z0-9_]{1,12}$/).nullable()),
});
export type TestInput = z.infer<typeof testSchema>;

export const questionSchema = z.object({
  kind: z.enum(["mc", "tf"]),
  body: z.string().trim().min(3, "Write the question.").max(1000, "Keep the question under 1,000 characters."),
  options: z.array(z.string().trim().max(300, "Keep each option under 300 characters.")),
  answer: z.coerce.number().int().min(0, "Choose the right answer."),
}).transform((q, ctx) => {
  if (q.kind === "tf") return { kind: "tf" as const, body: q.body, options: ["True", "False"], answer: Math.min(q.answer, 1) };
  const options = q.options.filter(Boolean);
  if (options.length < 2) { ctx.addIssue({ code: "custom", path: ["options"], message: "Give at least two options." }); return z.NEVER; }
  if (options.length > MAX_OPTIONS) { ctx.addIssue({ code: "custom", path: ["options"], message: `At most ${MAX_OPTIONS} options.` }); return z.NEVER; }
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) { ctx.addIssue({ code: "custom", path: ["options"], message: "Two options are the same." }); return z.NEVER; }
  // The answer is chosen among the options as typed (blanks included); map it onto the options kept.
  const chosen = q.options[q.answer];
  const answer = chosen ? options.indexOf(chosen) : -1;
  if (answer < 0) { ctx.addIssue({ code: "custom", path: ["answer"], message: "Choose the right answer among the options you filled in." }); return z.NEVER; }
  return { kind: "mc" as const, body: q.body, options, answer };
});
export type QuestionInput = z.output<typeof questionSchema>;

/**
 * Question rows from Excel: Question, Option A to Option F, Answer (a letter, or True/False).
 * Two options that read True and False make a true/false question.
 */
export function questionsFromSheet(rows: { row: number; values: Record<string, string> }[]): { questions: QuestionInput[]; errors: string[] } {
  const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");
  const questions: QuestionInput[] = [], errors: string[] = [];
  for (const r of rows) {
    const v = new Map(Object.entries(r.values).map(([k, x]) => [norm(k), x.trim()]));
    const body = v.get("question") ?? "";
    if (!body) continue;
    const options = LETTERS.map((l) => v.get(`option${l.toLowerCase()}`) ?? v.get(l.toLowerCase()) ?? "").filter(Boolean);
    const ans = (v.get("answer") ?? "").trim();
    const tf = options.length === 2 && options[0].toLowerCase() === "true" && options[1].toLowerCase() === "false";
    let answer = -1;
    if (/^[a-f]$/i.test(ans)) answer = ans.toUpperCase().charCodeAt(0) - 65;
    else if (ans) answer = options.findIndex((o) => o.toLowerCase() === ans.toLowerCase());
    if (!tf && options.length === 0 && /^(true|false)$/i.test(ans)) {
      questions.push({ kind: "tf", body, options: ["True", "False"], answer: /^true$/i.test(ans) ? 0 : 1 });
      continue;
    }
    const parsed = questionSchema.safeParse({ kind: tf ? "tf" : "mc", body, options, answer });
    if (!parsed.success) { errors.push(`Row ${r.row}: ${parsed.error.issues[0]?.message ?? "couldn't read this question."}`); continue; }
    if (answer < 0 || answer >= options.length) { errors.push(`Row ${r.row}: the answer must be the letter of one of the options.`); continue; }
    questions.push(parsed.data);
  }
  return { questions, errors };
}

// ------------------------------------------------------------------ timing

export type TestWhen = "upcoming" | "open" | "closed";
export function testWhen(t: { opens_at: string; closes_at: string }, now = new Date()): TestWhen {
  if (now < new Date(t.opens_at)) return "upcoming";
  return now < new Date(t.closes_at) ? "open" : "closed";
}

/** "12:05" style time left, never below zero. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

export type StudentTestState = "upcoming" | "open" | "in_progress" | "done" | "missed";
export const STUDENT_TEST_LABEL: Record<StudentTestState, string> = {
  upcoming: "Opens later", open: "Open now", in_progress: "In progress", done: "Done", missed: "Missed",
};

export function studentTestState(t: { opens_at: string; closes_at: string }, sitting: { submitted_at: string | null; deadline: string } | null, now = new Date()): StudentTestState {
  if (sitting?.submitted_at) return "done";
  if (sitting) return now.getTime() > new Date(sitting.deadline).getTime() + 10_000 ? "done" : "in_progress";
  const w = testWhen(t, now);
  return w === "upcoming" ? "upcoming" : w === "open" ? "open" : "missed";
}

/** A sitting's picture path: inside the school's folder, under the test. */
export const cbtImagePath = (schoolId: string, testId: string, id: string, ext: string) => `${schoolId}/${testId}/${id}.${ext}`;
