"use server";

import { z } from "zod";
import { isStudentEmail } from "@/lib/family-invites";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { quizStudent, studentQuiz, submitStudentQuiz, type StudentQuizView } from "@/lib/quiz-server";

const MESSAGES = {
  closed: "This quiz has closed.",
  not_yours: "This quiz isn't for you.",
  failed: "Couldn't send your answers. Check the connection and try again.",
} as const;

/** A signed-in student hands in their answers ({question id: position they picked, as shown}). */
export async function submitMyQuiz(quizId: string, answers: Record<string, number>): Promise<{ ok: true; view: StudentQuizView } | { ok: false; error: string }> {
  if (!z.uuid().safeParse(quizId).success || typeof answers !== "object" || !answers) return { ok: false, error: MESSAGES.failed };
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user || !isStudentEmail(auth.user.email)) return { ok: false, error: "Please sign in again." };
  const db = createAdminClient();
  const me = await quizStudent(db, auth.user.id);
  if (!me) return { ok: false, error: MESSAGES.not_yours };
  const r = await submitStudentQuiz(db, me, quizId, answers);
  if (r === "closed" || r === "not_yours" || r === "failed") return { ok: false, error: MESSAGES[r] };
  const view = await studentQuiz(db, me, quizId);
  return view ? { ok: true, view } : { ok: false, error: MESSAGES.failed };
}
