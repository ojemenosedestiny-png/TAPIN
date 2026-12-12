import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export type Mine = { guardianIds: string[]; students: { id: string; school_id: string; guardian_id: string }[]; userId: string };

/** The signed-in parent's own children, as proven by the database (parent_children uses their verified phone). */
export async function myChildren(): Promise<Mine | null> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;
  const { data } = await supabase.rpc("parent_children");
  const kids = (data ?? []) as { student_id: string; guardian_id: string }[];
  if (!kids.length) return null;
  const { data: rows } = await createAdminClient().from("students").select("id, school_id").in("id", kids.map((k) => k.student_id));
  const schoolOf = new Map((rows ?? []).map((r) => [r.id as string, r.school_id as string]));
  return {
    userId: auth.user.id,
    guardianIds: [...new Set(kids.map((k) => k.guardian_id))],
    students: kids.filter((k) => schoolOf.has(k.student_id)).map((k) => ({ id: k.student_id, guardian_id: k.guardian_id, school_id: schoolOf.get(k.student_id)! })),
  };
}

