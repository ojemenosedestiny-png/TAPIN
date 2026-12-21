import { NOT_ON_PLAN } from "@/lib/feature-guard";
import { NextResponse, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { getSchoolAccess } from "@/lib/plans";
import { photoSettings } from "@/lib/tap-photos-server";

/**
 * GET /api/kiosk — the kiosk's check-in (every minute). Confirms the token, marks the device
 * online, and returns only what the idle screen shows: school name, logo, device name, timezone, whether parents
 * tap at drop-off, and today's count ("Arrived today 186 / 240": students signed in / active students).
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { device } = auth;

  const db = createAdminClient();
  const today = localDate(new Date(), device.school.timezone);
  const [logo, { count: total }, { count: arrived }, access, photos] = await Promise.all([
    device.school.logo_url
      ? db.storage.from("photos").createSignedUrl(device.school.logo_url, 3600).then(({ data }) => data?.signedUrl ?? null)
      : Promise.resolve(null),
    db.from("students").select("id", { count: "exact", head: true }).eq("school_id", device.school.id).eq("status", "active"),
    db.from("attendance").select("id", { count: "exact", head: true }).eq("school_id", device.school.id).eq("holder_type", "student").eq("date", today).not("sign_in_at", "is", null),
    getSchoolAccess(db, device.school.id),
    photoSettings(db, device.school.id),
  ]);

  // Neither gate taps nor a church's check-in: nothing for this screen to do.
  if (!access.features.attendance && !access.features.church_checkin) return NextResponse.json({ error: NOT_ON_PLAN }, { status: 403 });

  return NextResponse.json(
    {
      device: { id: device.id, name: device.name },
      school: { name: device.school.name, logo_url: logo, timezone: device.school.timezone, kind: device.school.kind ?? "school", handover: !!device.school.handover_enabled && access.features.pickup === true, help: access.features.child_safety === true },
      // Photo at every tap: the kiosk keeps its camera ready and snaps at each tap (children with consent; adults if allowed).
      photo_snap: access.features.photo_snap ? { adults: photos.snapAdults } : null,
      today: { arrived: arrived ?? 0, total: total ?? 0 },
      server_time: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
