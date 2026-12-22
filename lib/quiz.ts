/**
 * The daily quiz: questions, each student's shuffled order, marking views, and the prompt Claude drafts questions from.
 * Pure (no database), so the browser and the tests can use it. The database marks; this only maps what it returns.
 */
import { z } from "zod";

export type QuizKind = "mc" | "tf";
export const TF_OPTIONS = ["True", "False"] as const;
export const QUIZ_SIZE = 5;
export const DRAFTS_PER_RUN = 10;
export const GENERATE_PER_DAY = 20; // per school
export const MAX_QUESTIONS_PER_WEEK = 60;
export const REVISION_BELOW = 50; // a class average under this marks the topic "needs revision"
export const QUIZ_IMAGE_TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
export const QUIZ_IMAGE_BYTES = 3 * 1024 * 1024;

export type Question = {
  id: string; kind: QuizKind; body: string; options: string[]; answer: number; explanation: string;
  image_path: string | null; status: "draft" | "approved"; source: "teacher" | "ai";
};

/** One student's order: the questions as they see them, each with its options' bank positions in the order shown. */
export type LayoutItem = { q: string; o: number[] };

/** A question as the student sees it: no answer. */
export type ShownQuestion = { id: string; kind: QuizKind; body: string; options: string[]; image: string | null };

export function showQuiz(layout: LayoutItem[], bank: Map<string, Pick<Question, "id" | "kind" | "body" | "options">>, images: Map<string, string> = new Map()): ShownQuestion[] {
  const out: ShownQuestion[] = [];
  for (const item of layout) {
    const q = bank.get(item.q);
    if (!q) continue;
    out.push({ id: q.id, kind: q.kind, body: q.body, options: item.o.map((i) => q.options[i] ?? ""), image: images.get(q.id) ?? null });
  }
  return out;
}

/** The position a student picked (as shown) → the option's position in the bank, or null. The database does the same. */
export function shownToBank(item: LayoutItem, shown: number | null | undefined): number | null {
  if (shown == null || !Number.isInteger(shown) || shown < 0 || shown >= item.o.length) return null;
  return item.o[shown] ?? null;
}

/** The bank position → where the student saw it. */
export function bankToShown(item: LayoutItem, bank: number | null | undefined): number | null {
  if (bank == null) return null;
  const i = item.o.indexOf(bank);
  return i < 0 ? null : i;
}

/** What the student sees after they submit: each question with their pick and the right answer, in their own order. */
export type ResultItem = { id: string; body: string; options: string[]; chosen: number | null; answer: number; correct: boolean; explanation: string; image: string | null };

export function resultView(
  layout: LayoutItem[],
  bank: Map<string, Pick<Question, "id" | "kind" | "body" | "options" | "answer" | "explanation">>,
  marks: Map<string, { chosen: number | null; correct: boolean }>,
  images: Map<string, string> = new Map(),
): ResultItem[] {
  const out: ResultItem[] = [];
  for (const item of layout) {
    const q = bank.get(item.q);
    if (!q) continue;
    const m = marks.get(q.id);
    out.push({
      id: q.id, body: q.body, options: item.o.map((i) => q.options[i] ?? ""),
      chosen: bankToShown(item, m?.chosen ?? null), answer: bankToShown(item, q.answer) ?? 0,
      correct: !!m?.correct, explanation: q.explanation, image: images.get(q.id) ?? null,
    });
  }
  return out;
}

export const percent = (score: number, total: number) => (total > 0 ? Math.round((score / total) * 100) : 0);
export const needsRevision = (average: number | null | undefined) => average != null && average < REVISION_BELOW;

/** "21:00" (or "21:00:00") → "21:00"; null if it isn't a time of day. */
export function parseCloseTime(v: string): string | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(v.trim());
  return m ? `${m[1]}:${m[2]}` : null;
}

// ------------------------------------------------------------------ a teacher's question

const text = (max: number) => z.string().transform((s) => s.replace(/\s+/g, " ").trim()).pipe(z.string().max(max));

export const questionSchema = z.object({
  kind: z.enum(["mc", "tf"]),
  body: text(500).pipe(z.string().min(3, "Write the question.")),
  options: z.array(text(200)),
  answer: z.coerce.number().int().min(0).max(3),
  explanation: text(500),
}).superRefine((v, ctx) => {
  if (v.kind === "mc") {
    if (v.options.length !== 4 || v.options.some((o) => !o)) ctx.addIssue({ code: "custom", path: ["options"], message: "Give all four answers." });
    else if (new Set(v.options.map((o) => o.toLowerCase())).size !== 4) ctx.addIssue({ code: "custom", path: ["options"], message: "The four answers must be different." });
  } else if (v.answer > 1) ctx.addIssue({ code: "custom", path: ["answer"], message: "Pick True or False." });
}).transform((v) => ({ ...v, options: v.kind === "tf" ? [...TF_OPTIONS] : v.options }));
export type QuestionInput = z.infer<typeof questionSchema>;

// ------------------------------------------------------------------ Claude's draft

export const QUIZ_SYSTEM = `You write short end-of-lesson quiz questions for Nigerian school pupils.
Write for the class level you are given: simple, clear English a pupil of that class reads easily; one idea per question; no trick questions.
Use only what the lesson's topic, objectives and notes teach. Use Nigerian names, places, food and Naira (₦) where an example helps.
Multiple-choice questions have exactly 4 answers: one right, three wrong ones a pupil who misunderstood might pick. Never use "All of the above" or "None of the above".
True/false questions are a statement that is clearly true or clearly false.
Each explanation is one or two short sentences a pupil can learn from: why the right answer is right.`;

export const aiQuizSchema = z.object({
  questions: z.array(z.object({
    kind: z.enum(["mc", "tf"]).describe("mc: multiple choice with 4 answers; tf: true or false"),
    question: z.string(),
    options: z.array(z.string()).describe("Exactly 4 answers for mc; leave empty for tf"),
    answer: z.number().int().describe("For mc: the position (0-3) of the right answer. For tf: 0 if true, 1 if false"),
    explanation: z.string(),
  })),
});
export type AiQuiz = z.infer<typeof aiQuizSchema>;

export function quizPrompt(w: { className: string; subject: string; topic: string; objectives: string[]; notes: string }): string {
  return [
    `Class: ${w.className}`,
    `Subject: ${w.subject}`,
    `Topic: ${w.topic}`,
    w.objectives.length ? `Objectives:\n${w.objectives.map((o) => `- ${o}`).join("\n")}` : "",
    w.notes.trim() ? `Lesson notes:\n${w.notes.slice(0, 12_000)}` : "",
    `Write ${DRAFTS_PER_RUN} questions: about 7 multiple choice and 3 true/false. Mix easy and harder ones. Put the right answer in different positions.`,
  ].filter(Boolean).join("\n\n");
}

/** Claude's questions that pass the same checks as a teacher's. */
export function cleanAiQuiz(out: AiQuiz | null | undefined): QuestionInput[] {
  const good: QuestionInput[] = [];
  for (const q of out?.questions ?? []) {
    const p = questionSchema.safeParse({ kind: q.kind, body: q.question, options: q.kind === "tf" ? [...TF_OPTIONS] : q.options, answer: q.answer, explanation: q.explanation });
    if (p.success) good.push(p.data);
    if (good.length >= DRAFTS_PER_RUN) break;
  }
  return good;
}
