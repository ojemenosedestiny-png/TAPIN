"use server";

import { z } from "zod";
import { isStudentEmail } from "@/lib/family-invites";
import { checkRateLimit } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { cbtStudent, finishSitting, noteLeave, saveAnswer, startSitting, type CbtCall } from "@/lib/cbt-server";

type Result = { ok: true; status: CbtCall } | { ok: false; error: string };

const MESSAGES: Partial<Record<CbtCall, string>> = {
  not_open: "This test hasn't opened yet.",
  closed: "This test has closed.",
  no_questions: "This test has no questions yet. Tell your teacher.",
  not_found: "This test isn't for you.",
  not_yours: "This test isn't for you.",
  not_in_test: "That question isn't in your test.",
  failed: "Couldn't reach the school. Check the connection and try again.",
};

async function me() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user || !isStudentEmail(auth.user.email)) return null;
  const db = createAdminClient();
  const s = await cbtStudent(db, auth.user.id);
  return s ? { db, s, userId: auth.user.id } : null;
}

const answer = (status: CbtCall): Result => (MESSAGES[status] ? { ok: false, error: MESSAGES[status]! } : { ok: true, status });

/** Starts the student's one sitting (or finds the one already started). */
export async function startTest(testId: string): Promise<Result> {
  if (!z.uuid().safeParse(testId).success) return { ok: false, error: MESSAGES.not_found! };
  const m = await me();
  if (!m) return { ok: false, error: "Please sign in again." };
  return answer(await startSitting(m.db, m.s, testId));
}

/** Saves one answer as soon as it's picked (shown position, or null to clear it). time_up: the clock ran out and the test was marked. */
export async function saveTestAnswer(sittingId: string, questionId: string, shown: number | null): Promise<Result> {
  if (!z.uuid().safeParse(sittingId).success || !z.uuid().safeParse(questionId).success || (shown != null && (!Number.isInteger(shown) || shown < 0 || shown > 5))) return { ok: false, error: MESSAGES.failed! };
  const m = await me();
  if (!m) return { ok: false, error: "Please sign in again." };
  if (!checkRateLimit(`cbt-save:${m.userId}`, { max: 600, windowMs: 10 * 60_000 }).ok) return { ok: false, error: "Slow down a little, then pick again." };
  return answer(await saveAnswer(m.db, m.s, sittingId, questionId, shown));
}

/** Hands the test in. It's marked straight away. */
export async function finishTest(sittingId: string): Promise<Result> {
  if (!z.uuid().safeParse(sittingId).success) return { ok: false, error: MESSAGES.failed! };
  const m = await me();
  if (!m) return { ok: false, error: "Please sign in again." };
  return answer(await finishSitting(m.db, m.s, sittingId));
}

/** Notes that the student switched away from the test (for the teacher's information only). */
export async function leftTest(sittingId: string): Promise<void> {
  if (!z.uuid().safeParse(sittingId).success) return;
  const m = await me();
  if (!m || !checkRateLimit(`cbt-leave:${m.userId}`, { max: 120, windowMs: 10 * 60_000 }).ok) return;
  await noteLeave(m.db, m.s, sittingId);
}
