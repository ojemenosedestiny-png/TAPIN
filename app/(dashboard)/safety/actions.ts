"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { idSchema } from "@/lib/validation";
import { requireSafetyPerson } from "@/lib/safety-guard";
import { closeHelpRequest } from "@/lib/safety-server";
import { closeIncident, sendIncidentNotices } from "@/lib/incidents-server";
import { processOutbox } from "@/lib/alerts";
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

/** The lead sends the calm notice to the chosen children's parents (affected or involved only; once each). */
export async function sendNotices(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await requireSafetyPerson();
  const id = idSchema.safeParse(fd.get("id"));
  const kids = fd.getAll("student").map((v) => idSchema.safeParse(v)).filter((r) => r.success).map((r) => r.data!);
  if (!id.success) return { errors: { _form: "Couldn't find that incident." } };
  if (!kids.length) return { errors: { _form: "Choose which children's parents to tell." } };
  const n = await sendIncidentNotices(db, { schoolId: user.schoolId, incidentId: id.data, studentIds: kids, actorId: user.id });
  if (n) await processOutbox(db, { schoolId: user.schoolId, limit: 20 }).catch(() => undefined);
  revalidatePath(`/safety/incidents/${id.data}`);
  return { ok: n ? `Sent to ${n} parent${n === 1 ? "" : "s"}.` : "Nothing sent: those parents were already told, or have no number on file." };
}

const closeIncidentForm = z.object({ id: idSchema, outcome: z.string().trim().min(2, "Write what was found and done.").max(1000, "Keep it under 1,000 characters.") });

export async function closeIncidentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await requireSafetyPerson();
  const parsed = closeIncidentForm.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: { outcome: parsed.error.issues[0]?.message ?? "Check the outcome." } };
  const ok = await closeIncident(db, { schoolId: user.schoolId, id: parsed.data.id, actorId: user.id, outcome: parsed.data.outcome });
  if (!ok) return { errors: { _form: "This incident is already closed." } };
  revalidatePath("/safety");
  revalidatePath(`/safety/incidents/${parsed.data.id}`);
  return { ok: "Closed and recorded." };
}
