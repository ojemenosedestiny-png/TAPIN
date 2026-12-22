import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { featureOff } from "@/lib/feature-guard";
import { syncStaffTap } from "@/lib/class-reader-server";

const body = z.object({
  uid: z.string().min(8).max(40),
  client_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  tapped_at: z.iso.datetime({ offset: true }),
});

/** POST /api/reader/staff-sync — a card the reader didn't know while offline (a teacher starting or ending a lesson). */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { reader: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid tap." }, { status: 400 });
  const db = createAdminClient();
  const off = await featureOff(db, auth.device.school.id, "lesson_loop");
  if (off) return off;
  try {
    const result = await syncStaffTap(db, auth.device, { uid: parsed.data.uid, tappedAt: new Date(parsed.data.tapped_at) });
    return NextResponse.json({ result }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("staff sync", (e as Error).message);
    return NextResponse.json({ error: "Couldn't send the tap." }, { status: 500 });
  }
}
