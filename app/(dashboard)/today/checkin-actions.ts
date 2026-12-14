"use server";

import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { idSchema } from "@/lib/validation";
import { answerCheckin } from "@/lib/wellbeing-server";

/** The class teacher answers a quiet check-in note: checked and fine, or raised with the safety lead. */
export async function answerCheckinAction(id: string, answer: "checked_fine" | "raised"): Promise<{ ok: boolean; error?: string }> {
  const user = await requireSchoolArea("today");
  const parsed = idSchema.safeParse(id);
  if (!parsed.success || (answer !== "checked_fine" && answer !== "raised")) return { ok: false, error: "Invalid choice." };
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "child_safety"))) return { ok: false, error: "Not available." };
  const ok = await answerCheckin(db, { schoolId: user.schoolId, userId: user.id, id: parsed.data, answer });
  if (!ok) return { ok: false, error: "This has already been answered." };
  revalidatePath("/today");
  return { ok: true };
}
