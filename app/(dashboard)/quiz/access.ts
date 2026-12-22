import type { SupabaseClient } from "@supabase/supabase-js";
import { isAdminRole } from "@/lib/auth/roles";
import type { SchoolUser } from "@/lib/auth/session";
import { myStaffId } from "@/lib/lesson-loop-server";
import { canEditScheme, schemeRights } from "@/lib/scheme-server";

/** Admins see every quiz; a teacher the quizzes from their own lessons and the classes and subjects they teach. */
export async function canSeeQuiz(db: SupabaseClient, user: SchoolUser, q: { staff_id: unknown; class_id: unknown; subject_id: unknown }): Promise<boolean> {
  if (isAdminRole(user.role)) return true;
  const staffId = await myStaffId(db, user);
  if (staffId && q.staff_id === staffId) return true;
  if (!q.class_id || !q.subject_id) return false;
  return canEditScheme(await schemeRights(db, user), q.class_id as string, q.subject_id as string);
}
