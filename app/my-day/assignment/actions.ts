"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isStudentEmail } from "@/lib/family-invites";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { fieldErrors } from "@/lib/validation";
import { handInSchema, studentFilePrefix } from "@/lib/assignments";
import { handIn, parseUploaded, startFileUpload } from "@/lib/assignments-server";
import { portalStudent } from "@/lib/teach-server";
import type { ActionState } from "@/components/forms/field";

/** The signed-in student, if their school has the student portal. */
async function me() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user || !isStudentEmail(auth.user.email)) return null;
  const db = createAdminClient();
  const s = await portalStudent(db, auth.user.id);
  return s ? { db, s } : null;
}

export async function startStudentUpload(name: string, size: number) {
  const ctx = await me();
  if (!ctx) return { ok: false as const, error: "Please sign in again." };
  if (!(await checkRateLimitShared(`student-upload:${ctx.s.id}`, { max: 40, windowMs: 60 * 60_000 })).ok) return { ok: false as const, error: "Too many uploads in an hour. Please wait a little." };
  return startFileUpload(ctx.db, studentFilePrefix(ctx.s.schoolId, ctx.s.id), String(name).slice(0, 200), Number(size));
}

const MESSAGES = {
  not_found: "This assignment isn't open to you.",
  marked: "Your teacher has already marked this, so it can't be changed.",
  empty: "Write your answer or add a file before handing in.",
  files: "Your files didn't arrive. Add them again and hand in.",
  error: "Couldn't hand it in. Check the connection and try again.",
} as const;

export async function handInWork(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await me();
  if (!ctx) return { errors: { _form: "Please sign in again." } };
  const id = z.uuid().safeParse(fd.get("assignment_id"));
  if (!id.success) return { errors: { _form: MESSAGES.not_found } };
  const parsed = handInSchema.safeParse({ body: String(fd.get("body") ?? "") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const files = parseUploaded(fd.get("files"), studentFilePrefix(ctx.s.schoolId, ctx.s.id));
  if (!files) return { errors: { _form: MESSAGES.files } };
  if (!(await checkRateLimitShared(`hand-in:${ctx.s.id}`, { max: 30, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many tries in an hour. Please wait a little." } };
  const r = await handIn(ctx.db, ctx.s, { assignmentId: id.data, body: parsed.data.body, files });
  if (r !== "ok") return { errors: { _form: MESSAGES[r] } };
  revalidatePath(`/my-day/assignment/${id.data}`);
  revalidatePath("/my-day");
  return { ok: "Handed in. Your teacher can see it now." };
}
