import { NextResponse, type NextRequest } from "next/server";
import { authenticateKiosk, type KioskDevice } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSchoolAccess, type Feature } from "@/lib/plans";

const no = (error: string, status: number) => ({ ok: false as const, res: NextResponse.json({ error }, { status }) });

/** A check-in tablet of a church that has children's check-in switched on. */
export async function churchDesk(req: NextRequest): Promise<{ ok: false; res: NextResponse } | { ok: true; device: KioskDevice; db: ReturnType<typeof createAdminClient>; features: Record<Feature, boolean> }> {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return no(auth.error, auth.status);
  if (auth.device.school.kind !== "church") return no("This tablet belongs to a school, not a church.", 409);
  const db = createAdminClient();
  const { features } = await getSchoolAccess(db, auth.device.school.id);
  if (!features.church_checkin) return no("Children's check-in is switched off for this church.", 409);
  return { ok: true, device: auth.device, db, features };
}
