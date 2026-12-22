"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { fieldErrors } from "@/lib/validation";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import type { ActionState } from "@/components/forms/field";
import { replySchema } from "@/lib/parent-portal";
import { setThreadStatus, staffReply } from "@/lib/messages-server";

async function staffer() {
  const user = await requireSchoolArea("messages");
  await requireFeature(user.schoolId, "parent_portal");
  return { user, me: { id: user.id, role: user.role, schoolId: user.schoolId } };
}

export async function replyToParent(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, me } = await staffer();
  const parsed = replySchema.safeParse({ threadId: fd.get("threadId"), body: String(fd.get("body") ?? "") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  if (!(await checkRateLimitShared(`staff-reply:${user.id}`, { max: 120, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many replies in an hour. Please wait a little." } };
  if (!(await staffReply(createAdminClient(), me, parsed.data.threadId, parsed.data.body))) return { errors: { _form: "Couldn't send. You may not have access to this conversation." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "message.reply", entity: "parent_threads", entityId: parsed.data.threadId, details: {} });
  revalidatePath(`/messages/${parsed.data.threadId}`);
  revalidatePath("/messages");
  return { ok: "Sent." };
}

export async function setConversation(threadId: string, status: "open" | "closed"): Promise<ActionState> {
  const { user, me } = await staffer();
  if (!z.uuid().safeParse(threadId).success || (status !== "open" && status !== "closed")) return { errors: { _form: "Invalid request." } };
  if (!(await setThreadStatus(createAdminClient(), me, threadId, status))) return { errors: { _form: "Couldn't change it." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: status === "closed" ? "message.close" : "message.reopen", entity: "parent_threads", entityId: threadId, details: {} });
  revalidatePath(`/messages/${threadId}`);
  revalidatePath("/messages");
  return { ok: status === "closed" ? "Closed." : "Reopened." };
}
