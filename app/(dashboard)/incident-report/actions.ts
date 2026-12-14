"use server";

import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { idSchema } from "@/lib/validation";
import { reportIncident } from "@/lib/incidents-server";
import { INCIDENT_ROLES, INCIDENT_TYPES, type IncidentRole, type IncidentType } from "@/lib/safety";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import type { ActionState } from "@/components/forms/field";

const form = z.object({
  type: z.enum(INCIDENT_TYPES as [string, ...string[]], { message: "Choose what happened." }),
  place: z.string().trim().min(2, "Where did it happen?").max(80, "Keep it under 80 characters."),
  happened_at: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "When did it happen?")]),
  note: z.string().trim().max(1000, "Keep it under 1,000 characters.").optional(),
  tz_offset: z.coerce.number().int().min(-840).max(840),
});

/** Any teacher or admin reports an incident. It goes to the safety leads only; the report form is then cleared. */
export async function submitIncident(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("incident-report");
  await requireFeature(user.schoolId, "child_safety");
  if (!(await checkRateLimitShared(`incident:${user.id}`, { max: 20, windowMs: 60 * 60_000 })).ok) return { errors: { _form: "Too many reports in an hour. Please try again later." } };
  const parsed = form.safeParse(Object.fromEntries(fd));
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const i of parsed.error.issues) errors[String(i.path[0] ?? "_form")] ??= i.message;
    return { errors };
  }
  const people: { studentId: string; role: IncidentRole }[] = [];
  for (let i = 1; i <= 8; i++) {
    const id = idSchema.safeParse(fd.get(`child_${i}`));
    const role = fd.get(`role_${i}`);
    if (id.success && typeof role === "string" && (INCIDENT_ROLES as readonly string[]).includes(role)) people.push({ studentId: id.data, role: role as IncidentRole });
  }
  if (!people.length) return { errors: { child_1: "Choose at least one child." } };
  // The browser sends local time and its offset; Nigeria is UTC+1 all year.
  const happenedAt = parsed.data.happened_at ? new Date(Date.parse(`${parsed.data.happened_at}:00Z`) + parsed.data.tz_offset * 60_000) : new Date();
  if (Number.isNaN(happenedAt.getTime()) || happenedAt.getTime() > Date.now() + 5 * 60_000) return { errors: { happened_at: "That time is in the future." } };
  const r = await reportIncident(createAdminClient(), {
    schoolId: user.schoolId, type: parsed.data.type as IncidentType, place: parsed.data.place, happenedAt, note: parsed.data.note || null,
    people, source: "dashboard", reportedByUser: user.id,
  });
  if (!r.ok) return { errors: { _form: r.error } };
  return { ok: "Reported. The school's safety leads have it. Parents aren't told until a lead has looked into it." };
}
