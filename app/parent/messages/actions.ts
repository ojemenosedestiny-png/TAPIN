"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { fieldErrors } from "@/lib/validation";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import type { ActionState } from "@/components/forms/field";
import { newThreadSchema, replySchema } from "@/lib/parent-portal";
import { myFamily, parentReply, startThread } from "@/lib/parent-portal-server";

/** A parent writes to the class teacher or the office about one of their own children. */
export async function startConversation(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = newThreadSchema.safeParse({
    studentId: String(fd.get("studentId") ?? ""), recipient: fd.get("recipient"), subject: String(fd.get("subject") ?? ""), body: String(fd.get("body") ?? ""),
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const fam = await myFamily();
  const kid = fam?.kids.find((k) => k.student_id === parsed.data.studentId);
  if (!fam || !kid) return { errors: { _form: "We couldn't find that child. Please sign in again." } };
  const db = createAdminClient();
  if (!(await schoolHas(db, kid.school_id, "parent_portal"))) return { errors: { _form: "Your school doesn't take messages here yet." } };
  if (parsed.data.recipient === "class_teacher") {
    const { data: c } = kid.class_id ? await db.from("classes").select("class_teacher_id").eq("id", kid.class_id).maybeSingle() : { data: null };
    if (!c?.class_teacher_id) return { errors: { recipient: `${kid.first_name}'s class has no class teacher set yet. Write to the school office instead.` } };
  }
  if (!(await checkRateLimitShared(`parent-thread:${fam.userId}`, { max: 10, windowMs: 24 * 60 * 60_000 })).ok) return { errors: { _form: "You've started a lot of conversations today. Please reply in an existing one, or try tomorrow." } };
  const id = await startThread(db, { kid, recipient: parsed.data.recipient, subject: parsed.data.subject, body: parsed.data.body });
  if (!id) return { errors: { _form: "Couldn't send. Please try again." } };
  revalidatePath("/parent", "layout");
  redirect(`/parent/messages/${id}?sent=1`);
}

export async function replyAsParent(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = replySchema.safeParse({ threadId: fd.get("threadId"), body: String(fd.get("body") ?? "") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const fam = await myFamily();
  if (!fam) return { errors: { _form: "Please sign in again." } };
  if (!(await checkRateLimitShared(`parent-reply:${fam.userId}`, { max: 60, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many messages in an hour. Please wait a little." } };
  if (!(await parentReply(createAdminClient(), { threadId: parsed.data.threadId, guardianIds: fam.guardianIds, body: parsed.data.body }))) return { errors: { _form: "Couldn't send. Please try again." } };
  revalidatePath("/parent", "layout");
  return { ok: "Sent." };
}
