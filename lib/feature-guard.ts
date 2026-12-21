import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas, type Feature } from "@/lib/plans";

export const NOT_ON_PLAN = "This isn't available on your plan.";

/** Pages and actions for a feature that's switched off for this school: "not available on your plan". */
export async function requireFeature(schoolId: string | null, feature: Feature): Promise<void> {
  if (!(await schoolHas(createAdminClient(), schoolId, feature))) redirect("/not-available");
}

/**
 * The same for API routes: the answer to send back when the feature is off, or null when it's on.
 * 409, not 403: a kiosk or class reader takes 403 to mean it was revoked, and stops working altogether.
 */
export async function featureOff(db: Parameters<typeof schoolHas>[0], schoolId: string | null, feature: Feature): Promise<NextResponse<{ error: string }> | null> {
  return (await schoolHas(db, schoolId, feature)) ? null : NextResponse.json({ error: NOT_ON_PLAN }, { status: 409, headers: { "Cache-Control": "no-store" } });
}
