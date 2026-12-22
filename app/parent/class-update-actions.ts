"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { myChildren } from "@/lib/parent-children";
import { schoolHas } from "@/lib/plans";
import { idSchema } from "@/lib/validation";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { CLASS_UPDATE_MODES, type ClassUpdateMode } from "@/lib/class-updates";
import { setClassUpdates } from "@/lib/class-updates-server";

/** A parent chooses lesson updates for one of their own children (proven by parent_children). */
export async function chooseClassUpdates(studentId: string, mode: ClassUpdateMode): Promise<{ ok: boolean; error?: string }> {
  const id = idSchema.safeParse(studentId);
  if (!id.success || !CLASS_UPDATE_MODES.includes(mode)) return { ok: false, error: "Invalid choice." };
  const me = await myChildren();
  const links = me?.students.filter((s) => s.id === id.data) ?? [];
  if (!me || !links.length) return { ok: false, error: "We couldn't find that child." };
  if (!(await checkRateLimitShared(`parent-cu:${me.userId}`, { max: 30, windowMs: 60 * 60_000 })).ok) return { ok: false, error: "Too many changes. Please try again later." };
  const db = createAdminClient();
  const schoolId = links[0]!.school_id;
  if (!(await schoolHas(db, schoolId, "class_updates")) || !(await schoolHas(db, schoolId, "class_mode"))) return { ok: false, error: "Your school doesn't send lesson updates yet." };
  const ok = await setClassUpdates(db, links.map((l) => ({ guardianId: l.guardian_id, studentId: l.id, schoolId })), mode, "portal");
  if (!ok) return { ok: false, error: "Couldn't save your choice. Please try again." };
  revalidatePath("/parent", "layout");
  return { ok: true };
}
