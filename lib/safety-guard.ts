import { notFound } from "next/navigation";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { safetyRoleOf } from "@/lib/safety-server";

/** The signed-in safety lead or principal, or a 404 for everyone else (they never learn what's here). */
export async function requireSafetyPerson() {
  const user = await requireSchoolArea("safety");
  await requireFeature(user.schoolId, "child_safety");
  const db = createAdminClient();
  const role = await safetyRoleOf(db, user.schoolId, user.id);
  if (!role) notFound();
  return { user, role, db };
}
