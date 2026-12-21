"use server";

import { isAdminRole } from "@/lib/auth/roles";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { schoolHas } from "@/lib/plans";
import { fieldErrors } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";

const schema = z.object({
  per_class_per_day: z.coerce.number().int().min(1, "At least 1.").max(10, "At most 10."),
  who: z.enum(["teachers", "teachers_and_admins"]),
  keep_days: z.coerce.number().int().min(1, "At least 1 day.").max(90, "At most 90 days."),
});

/** Moments: how many per class per day, who can take them, and when photos are deleted. */
export async function saveMomentsSettings(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  if (!isAdminRole(user.role)) return { errors: { _form: "Only a school admin can change this." } };
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "moments"))) return { errors: { _form: "Moments aren't switched on for your school." } };
  const parsed = schema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { error } = await db.from("moments_settings").upsert({ school_id: user.schoolId, ...parsed.data, updated_by: user.id, updated_at: new Date().toISOString() }, { onConflict: "school_id" });
  if (error) return { errors: { _form: "Could not save. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "moments.settings", entity: "moments_settings", entityId: user.schoolId, details: parsed.data });
  revalidatePath("/settings");
  return { ok: "Moments settings saved." };
}
