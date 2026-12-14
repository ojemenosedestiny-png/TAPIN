"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { idSchema } from "@/lib/validation";
import { requireSafetyPerson } from "@/lib/safety-guard";
import { closeHelpRequest } from "@/lib/safety-server";
import type { ActionState } from "@/components/forms/field";

const closeForm = z.object({
  id: idSchema,
  outcome: z.string().trim().min(2, "Write what happened and what was done.").max(1000, "Keep it under 1,000 characters."),
  parent_told: z.enum(["yes", "no"], { message: "Choose whether the parents were told." }),
  parent_told_by: z.string().trim().max(120).optional(),
  reason: z.string().trim().min(2, "Give the reason for this decision.").max(500, "Keep it under 500 characters."),
}).refine((v) => v.parent_told === "no" || (v.parent_told_by ?? "").length >= 2, { path: ["parent_told_by"], message: "Who told the parents?" });

/** The safety lead closes a help request with the outcome and the parents decision (who, and why). */
export async function closeHelp(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await requireSafetyPerson();
  const parsed = closeForm.safeParse(Object.fromEntries(fd));
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const i of parsed.error.issues) errors[String(i.path[0] ?? "_form")] ??= i.message;
    return { errors };
  }
  const v = parsed.data;
  const ok = await closeHelpRequest(db, { schoolId: user.schoolId, id: v.id, actorId: user.id, outcome: v.outcome, parentTold: v.parent_told === "yes", parentToldBy: v.parent_told_by || null, reason: v.reason });
  if (!ok) return { errors: { _form: "This request is already closed." } };
  revalidatePath("/safety");
  revalidatePath(`/safety/help/${v.id}`);
  return { ok: "Closed and recorded." };
}
