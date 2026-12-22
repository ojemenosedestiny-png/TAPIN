/**
 * The daily quiz on the server. Release, adding students and marking run in the database (release_quiz,
 * quiz_add_students, submit_quiz: service role only); this file gathers what each page shows.
 * Env: ANTHROPIC_API_KEY (drafting questions; without it teachers still write their own).
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { resourceLinks } from "@/lib/scheme-server";
import { localDate } from "@/lib/time";
import {
  GENERATE_PER_DAY, MAX_QUESTIONS_PER_WEEK, QUIZ_SYSTEM, aiQuizSchema, cleanAiQuiz, needsRevision, quizPrompt, resultView, showQuiz,
  type AiQuiz, type LayoutItem, type Question, type ResultItem, type ShownQuestion,
} from "@/lib/quiz";

type Db = SupabaseClient;
export const QUIZ_MODEL = "claude-opus-5-5";

export async function quizOn(db: Db, schoolId: string): Promise<boolean> {
  return schoolHas(db, schoolId, "daily_quiz");
}

// ------------------------------------------------------------------ release (after tap-out)

/** Releases the lesson's quiz when it was covered fully or partly. Never throws: tap-out must not fail because of it. */
export async function releaseQuiz(db: Db, lessonId: string, now = new Date()): Promise<string | null> {
  try {
    const { data, error } = await db.rpc("release_quiz", { p_lesson: lessonId, p_now: now.toISOString() });
    if (error) { console.error(`[quiz] release failed: ${error.code ?? "error"}`); return null; }
    return (data as { status?: string } | null)?.status ?? null;
  } catch (e) {
    console.error("[quiz] release failed", (e as Error).message.slice(0, 80));
    return null;
  }
}

// ------------------------------------------------------------------ Claude drafts questions

export type QuizAi = { draft(prompt: string): Promise<AiQuiz | null> };

let client: Anthropic | null = null;
async function draft(prompt: string): Promise<AiQuiz | null> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  client ??= new Anthropic();
  try {
    const res = await client.beta.messages.parse({
      model: QUIZ_MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: QUIZ_SYSTEM,
      output_config: { effort: "medium", format: betaZodOutputFormat(aiQuizSchema) },
      messages: [{ role: "user", content: prompt }],
    });
    if (res.stop_reason === "refusal") { console.warn("[quiz] the draft was declined"); return null; }
    return res.parsed_output ?? null;
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) console.error("[quiz] Claude rate limit");
    else if (e instanceof Anthropic.AuthenticationError) console.error("[quiz] ANTHROPIC_API_KEY was refused");
    else if (e instanceof Anthropic.APIError) console.error(`[quiz] Claude error ${e.status}`);
    else console.error("[quiz] draft failed", (e as Error).message.slice(0, 80));
    return null;
  }
}
export const realQuizAi: QuizAi = { draft };
export const quizAiReady = () => !!process.env.ANTHROPIC_API_KEY?.trim();

/** Claude writes up to 10 draft questions for a week from its topic, objectives and notes. Nothing goes live until approved. */
export async function generateQuestions(
  db: Db, o: { schoolId: string; weekId: string; userId: string }, ai: QuizAi = realQuizAi,
): Promise<{ ok: number } | { error: string }> {
  if (ai === realQuizAi && !quizAiReady()) return { error: "Question drafting isn't set up yet. You can still add questions yourself." };
  const { data: w } = await db.from("scheme_weeks").select("id, topic, objectives, notes, scheme_id, schemes(class_id, subject_id)")
    .eq("id", o.weekId).eq("school_id", o.schoolId).maybeSingle();
  if (!w) return { error: "That week wasn't found." };
  if (!(w.topic as string)?.trim()) return { error: "Give the week a topic first." };
  const { count } = await db.from("quiz_questions").select("id", { count: "exact", head: true }).eq("week_id", o.weekId);
  if ((count ?? 0) + 10 > MAX_QUESTIONS_PER_WEEK) return { error: `A week can hold ${MAX_QUESTIONS_PER_WEEK} questions. Delete some first.` };
  if (!(await checkRateLimitShared(`quiz-gen:${o.schoolId}`, { max: GENERATE_PER_DAY, windowMs: 24 * 60 * 60_000 })).ok) {
    return { error: `Your school has drafted questions ${GENERATE_PER_DAY} times today, the most for one day. Try again tomorrow.` };
  }
  const s = w.schemes as unknown as { class_id: string; subject_id: string } | null;
  const [{ data: cls }, { data: subject }] = await Promise.all([
    db.from("classes").select("name").eq("id", s?.class_id ?? "").maybeSingle(),
    db.from("subjects").select("name").eq("id", s?.subject_id ?? "").maybeSingle(),
  ]);
  const out = await ai.draft(quizPrompt({
    className: (cls?.name as string) ?? "Primary school", subject: (subject?.name as string) ?? "",
    topic: w.topic as string, objectives: (w.objectives as string[]) ?? [], notes: (w.notes as string) ?? "",
  }));
  const qs = cleanAiQuiz(out);
  if (!qs.length) return { error: "Couldn't draft questions just now. Please try again in a few minutes." };
  const { error } = await db.from("quiz_questions").insert(qs.map((q) => ({
    school_id: o.schoolId, week_id: o.weekId, kind: q.kind, body: q.body, options: q.options, answer: q.answer,
    explanation: q.explanation, status: "draft", source: "ai", created_by: o.userId,
  })));
  if (error) return { error: "Couldn't save the questions. Please try again." };
  return { ok: qs.length };
}

// ------------------------------------------------------------------ images

const imageLinks = async (db: Db, schoolId: string, qs: { id: string; image_path: string | null }[]) => {
  const links = await resourceLinks(db, schoolId, qs.flatMap((q) => (q.image_path ? [q.image_path] : [])));
  return new Map(qs.flatMap((q) => (q.image_path && links.get(q.image_path) ? [[q.id, links.get(q.image_path)!] as const] : [])));
};

// ------------------------------------------------------------------ the student

export type QuizStudent = { id: string; schoolId: string; classId: string | null; timezone: string };

/** The student behind a student login, if the school has the daily quiz. */
export async function quizStudent(db: Db, userId: string): Promise<QuizStudent | null> {
  const { data } = await db.from("students").select("id, school_id, class_id, schools(timezone)").eq("login_id", userId).eq("status", "active").maybeSingle();
  if (!data || !(await quizOn(db, data.school_id as string))) return null;
  return {
    id: data.id as string, schoolId: data.school_id as string, classId: (data.class_id as string) ?? null,
    timezone: (data.schools as unknown as { timezone: string } | null)?.timezone ?? "Africa/Lagos",
  };
}

export type StudentQuizCard = { id: string; subject: string; topic: string | null; closesAt: string; state: "open" | "done" | "missed"; score?: number; total?: number };

/** Today's quizzes for this student: open ones first, then done and missed. */
export async function studentQuizzes(db: Db, s: QuizStudent, now = new Date()): Promise<StudentQuizCard[]> {
  const since = new Date(now.getTime() - 36 * 3_600_000).toISOString();
  const { data } = await db.from("quiz_recipients").select("quiz_id, quizzes!inner(id, subject_name, topic, closes_at, released_at)")
    .eq("student_id", s.id).gte("added_at", since).order("added_at", { ascending: false }).limit(20);
  const rows = (data ?? []).map((r) => r.quizzes as unknown as { id: string; subject_name: string; topic: string | null; closes_at: string; released_at: string });
  const today = localDate(now, s.timezone);
  const shown = rows.filter((q) => new Date(q.closes_at) > now || localDate(q.released_at, s.timezone) === today);
  if (!shown.length) return [];
  const { data: tries } = await db.from("quiz_attempts").select("quiz_id, score, total").eq("student_id", s.id).in("quiz_id", shown.map((q) => q.id));
  const done = new Map((tries ?? []).map((t) => [t.quiz_id as string, t]));
  const order = { open: 0, done: 1, missed: 2 } as const;
  return shown.map((q): StudentQuizCard => {
    const t = done.get(q.id);
    const state = t ? "done" : new Date(q.closes_at) > now ? "open" : "missed";
    return { id: q.id, subject: q.subject_name, topic: q.topic, closesAt: q.closes_at, state, ...(t ? { score: t.score as number, total: t.total as number } : {}) };
  }).sort((a, b) => order[a.state] - order[b.state]);
}

export type StudentQuizView =
  | { mode: "take"; subject: string; topic: string | null; closesAt: string; questions: ShownQuestion[] }
  | { mode: "done"; subject: string; topic: string | null; score: number; total: number; results: ResultItem[] }
  | { mode: "closed"; subject: string; topic: string | null };

/** One quiz for the student who was sent it, or null. Questions in their own order; answers only after they submit. */
export async function studentQuiz(db: Db, s: QuizStudent, quizId: string, now = new Date()): Promise<StudentQuizView | null> {
  const { data: r } = await db.from("quiz_recipients").select("layout, quizzes!inner(id, school_id, subject_name, topic, closes_at, question_ids)")
    .eq("quiz_id", quizId).eq("student_id", s.id).maybeSingle();
  if (!r) return null;
  const q = r.quizzes as unknown as { id: string; school_id: string; subject_name: string; topic: string | null; closes_at: string; question_ids: string[] };
  if (q.school_id !== s.schoolId) return null;
  const layout = (r.layout ?? []) as LayoutItem[];
  const { data: attempt } = await db.from("quiz_attempts").select("id, score, total").eq("quiz_id", quizId).eq("student_id", s.id).maybeSingle();
  const head = { subject: q.subject_name, topic: q.topic };
  if (!attempt && new Date(q.closes_at) <= now) return { mode: "closed", ...head };
  const { data: bankRows } = await db.from("quiz_questions").select(attempt ? "id, kind, body, options, answer, explanation, image_path" : "id, kind, body, options, image_path")
    .in("id", q.question_ids).eq("school_id", s.schoolId);
  const bank = (bankRows ?? []) as unknown as Question[];
  const images = await imageLinks(db, s.schoolId, bank);
  const byId = new Map(bank.map((b) => [b.id, b]));
  if (!attempt) return { mode: "take", ...head, closesAt: q.closes_at, questions: showQuiz(layout, byId, images) };
  const { data: answers } = await db.from("quiz_answers").select("question_id, chosen, correct").eq("attempt_id", attempt.id);
  const marks = new Map((answers ?? []).map((a) => [a.question_id as string, { chosen: a.chosen as number | null, correct: a.correct as boolean }]));
  return { mode: "done", ...head, score: attempt.score as number, total: attempt.total as number, results: resultView(layout, byId, marks, images) };
}

/** Marks the student's answers ({question id: position as shown}). One attempt; the database refuses a second. */
export async function submitStudentQuiz(db: Db, s: QuizStudent, quizId: string, answers: Record<string, number>, now = new Date()): Promise<"marked" | "done" | "closed" | "not_yours" | "failed"> {
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(answers)) if (/^[0-9a-f-]{36}$/i.test(k) && Number.isInteger(v) && v >= 0 && v < 4) clean[k] = v;
  const { data, error } = await db.rpc("submit_quiz", { p_quiz: quizId, p_student: s.id, p_answers: clean, p_now: now.toISOString() });
  if (error) { console.error(`[quiz] submit failed: ${error.code ?? "error"}`); return "failed"; }
  const st = (data as { status?: string } | null)?.status;
  return st === "marked" || st === "done" || st === "closed" || st === "not_yours" ? st : "failed";
}

// ------------------------------------------------------------------ teachers and admins

export type QuizSummary = {
  id: string; lesson_id: string; class_name: string; subject_name: string; topic: string | null; released_at: string; closes_at: string;
  recipients: number; attempts: number; average: number | null; needs_revision: boolean; staff_id: string | null;
};
const SUMMARY = "id, lesson_id, class_name, subject_name, topic, released_at, closes_at, recipients, attempts, average, needs_revision, staff_id";

export async function quizList(db: Db, schoolId: string, o: { staffId?: string | null; limit?: number } = {}): Promise<QuizSummary[]> {
  let q = db.from("quizzes").select(SUMMARY).eq("school_id", schoolId).order("released_at", { ascending: false }).limit(o.limit ?? 60);
  if (o.staffId !== undefined) q = q.eq("staff_id", o.staffId ?? "00000000-0000-0000-0000-000000000000");
  const { data } = await q;
  return ((data ?? []) as QuizSummary[]).map((r) => ({ ...r, average: r.average == null ? null : Number(r.average) }));
}

export type QuizDetail = QuizSummary & {
  students: { id: string; name: string; reason: "present" | "added"; score: number | null; total: number | null; submittedAt: string | null }[];
  questions: { id: string; body: string; kind: "mc" | "tf"; options: string[]; answer: number; right: number; answered: number; picks: number[] }[];
  notSent: number;
};

/** One quiz's results: each student, who hasn't attempted, and each question hardest first. */
export async function quizDetail(db: Db, schoolId: string, quizId: string): Promise<QuizDetail | null> {
  const { data: q } = await db.from("quizzes").select(`${SUMMARY}, class_id, question_ids`).eq("id", quizId).eq("school_id", schoolId).maybeSingle();
  if (!q) return null;
  const [{ data: recips }, { data: tries }, { data: bank }, { count: classSize }] = await Promise.all([
    db.from("quiz_recipients").select("student_id, reason, students(first_name, last_name)").eq("quiz_id", quizId),
    db.from("quiz_attempts").select("id, student_id, score, total, submitted_at").eq("quiz_id", quizId),
    db.from("quiz_questions").select("id, body, kind, options, answer").in("id", q.question_ids as string[]),
    db.from("students").select("id", { count: "exact", head: true }).eq("school_id", schoolId).eq("class_id", q.class_id ?? "").eq("status", "active"),
  ]);
  const attemptIds = (tries ?? []).map((t) => t.id as string);
  const { data: answers } = attemptIds.length ? await db.from("quiz_answers").select("question_id, chosen, correct").in("attempt_id", attemptIds) : { data: [] };
  const byStudent = new Map((tries ?? []).map((t) => [t.student_id as string, t]));
  const students = (recips ?? []).map((r) => {
    const n = r.students as unknown as { first_name: string; last_name: string } | null;
    const t = byStudent.get(r.student_id as string);
    return {
      id: r.student_id as string, name: n ? `${n.first_name} ${n.last_name}` : "Student", reason: r.reason as "present" | "added",
      score: t ? (t.score as number) : null, total: t ? (t.total as number) : null, submittedAt: t ? (t.submitted_at as string) : null,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const questions = ((bank ?? []) as { id: string; body: string; kind: "mc" | "tf"; options: string[]; answer: number }[]).map((b) => {
    const mine = (answers ?? []).filter((a) => a.question_id === b.id);
    const picks = b.options.map((_, i) => mine.filter((a) => a.chosen === i).length);
    return { ...b, right: mine.filter((a) => a.correct).length, answered: mine.length, picks };
  }).sort((a, b) => (a.answered ? a.right / a.answered : 1) - (b.answered ? b.right / b.answered : 1));
  return {
    ...(q as unknown as QuizSummary), average: q.average == null ? null : Number(q.average),
    students, questions, notSent: Math.max(0, (classSize ?? 0) - students.length),
  };
}

/**
 * The last quiz on this class and subject (before the lesson being taught now), if its class average was under 50%.
 * Shown on the teacher's next lesson for that class.
 */
export async function revisionNote(db: Db, schoolId: string, classId: string | null, subjectId: string | null, exceptLessonId?: string | null): Promise<{ topic: string; average: number } | null> {
  if (!classId || !subjectId || !(await quizOn(db, schoolId))) return null;
  let q = db.from("quizzes").select("topic, average, needs_revision, lesson_id").eq("school_id", schoolId).eq("class_id", classId).eq("subject_id", subjectId)
    .gte("released_at", new Date(Date.now() - 21 * 86_400_000).toISOString()).order("released_at", { ascending: false }).limit(1);
  if (exceptLessonId) q = q.neq("lesson_id", exceptLessonId);
  const { data } = await q;
  const last = data?.[0];
  if (!last || !last.needs_revision || !needsRevision(Number(last.average))) return null;
  return { topic: (last.topic as string) ?? "The last topic", average: Math.round(Number(last.average)) };
}

export type QuizSettings = { closes_at: string; parents_see: boolean };
export async function quizSettings(db: Db, schoolId: string): Promise<QuizSettings> {
  const { data } = await db.from("quiz_settings").select("closes_at, parents_see").eq("school_id", schoolId).maybeSingle();
  return { closes_at: ((data?.closes_at as string) ?? "21:00").slice(0, 5), parents_see: !!data?.parents_see };
}

/** A parent's children's quiz scores from the last 2 weeks; only children whose school shows them to parents are in the map. */
export async function parentQuizScores(db: Db, schoolId: string, studentIds: string[]): Promise<Map<string, { subject: string; topic: string | null; score: number; total: number; at: string }[]>> {
  const out = new Map<string, { subject: string; topic: string | null; score: number; total: number; at: string }[]>();
  if (!studentIds.length || !(await quizOn(db, schoolId)) || !(await quizSettings(db, schoolId)).parents_see) return out;
  for (const id of studentIds) out.set(id, []);
  const { data } = await db.from("quiz_attempts").select("student_id, score, total, submitted_at, quizzes(subject_name, topic)")
    .eq("school_id", schoolId).in("student_id", studentIds).gte("submitted_at", new Date(Date.now() - 14 * 86_400_000).toISOString())
    .order("submitted_at", { ascending: false }).limit(60);
  for (const a of data ?? []) {
    const z = a.quizzes as unknown as { subject_name: string; topic: string | null } | null;
    const list = out.get(a.student_id as string) ?? [];
    if (list.length < 8) list.push({ subject: z?.subject_name ?? "", topic: z?.topic ?? null, score: a.score as number, total: a.total as number, at: a.submitted_at as string });
    out.set(a.student_id as string, list);
  }
  return out;
}
