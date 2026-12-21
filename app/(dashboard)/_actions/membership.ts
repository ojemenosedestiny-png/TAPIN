"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";
import { homePath, isRole } from "@/lib/auth/roles";
import { LAST_ACTIVE_COOKIE } from "@/lib/auth/idle";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { idSchema } from "@/lib/validation";
import { myMemberships } from "@/lib/team";

/** Work as another of your own roles, here or at another school. The database refuses one that isn't yours. */
export async function switchMembership(fd: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.needsMfa) redirect("/auth/mfa");
  const [schoolId, role] = String(fd.get("membership") ?? "").split(":");
  if (!idSchema.safeParse(schoolId).success || !isRole(role)) redirect("/");
  const db = createAdminClient();
  const target = (await myMemberships(db, user.id)).find((m) => m.schoolId === schoolId && m.role === role);
  if (!target) redirect("/");
  const { data, error } = await db.rpc("member_switch", { p_user: user.id, p_school: schoolId, p_role: role });
  if (error || !data) throw new Error("Could not switch. Please try again.");
  redirect(homePath(target.role, target.kind));
}

/** Staff who are also parents: sign out of the staff login and on to the parent portal, which sends a code to their phone. */
export async function openParentPortal(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  (await cookies()).delete(LAST_ACTIVE_COOKIE);
  redirect("/parent/login");
}
