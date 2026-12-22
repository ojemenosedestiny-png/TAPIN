/**
 * A school TapIn has suspended stays paused, except what keeps children safe: gate taps and arrival alerts, class
 * readers (missing-child alerts), pickup, emergency and help. Money (till, top-ups, withdrawals, fee payments) and new
 * student sign-ins wait until it is back. The dashboard side is in lib/auth/session.ts (OPEN_WHEN_SUSPENDED).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const PAUSED_MONEY = "TapIn is paused for this school at the moment, so payments can't be made. Please check with the school.";

export async function isSuspended(db: SupabaseClient, schoolId: string): Promise<boolean> {
  const { data } = await db.from("schools").select("status").eq("id", schoolId).maybeSingle();
  return data?.status === "suspended";
}
