/** Parents' sign-ins in the History of each school that has them on file (server only). No phone numbers recorded. */
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export async function auditParent(phone: string, action: "parent.sign_in" | "parent.locked", details: Record<string, unknown>) {
  const { data } = await createAdminClient().from("guardians").select("id, school_id").eq("phone", phone).limit(20);
  const seen = new Set<string>();
  for (const g of data ?? []) {
    if (seen.has(g.school_id)) continue;
    seen.add(g.school_id);
    await writeAudit({ schoolId: g.school_id, actorId: null, action, entity: "guardians", entityId: g.id, details });
  }
}
