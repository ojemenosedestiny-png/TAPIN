import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas, type Feature } from "@/lib/plans";

/** Pages for a feature that's switched off for this school don't exist for it. */
export async function requireFeature(schoolId: string | null, feature: Feature): Promise<void> {
  if (!(await schoolHas(createAdminClient(), schoolId, feature))) notFound();
}
