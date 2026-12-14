import { NextResponse, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { readerBoot } from "@/lib/class-reader-server";

/**
 * GET /api/reader — what a class reader shows: its class (or, in a shared room, the class with a lesson there), the
 * running lesson, and each student's gate and class status (first name and surname initial, card numbers for offline
 * taps). No phone numbers, no other classes. ?photos=1 adds 10-minute photo links (the reader keeps them in memory only).
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req, { reader: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "class_mode"))) {
    return NextResponse.json({ error: "Class readers aren't switched on for this school." }, { status: 403 });
  }
  const data = await readerBoot(db, auth.device, { photos: req.nextUrl.searchParams.get("photos") === "1" });
  if (!data) return NextResponse.json({ error: "This reader's class no longer exists. Ask the school admin." }, { status: 403 });
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
