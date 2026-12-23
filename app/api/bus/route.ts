import { NextResponse, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { busBoot } from "@/lib/transport-server";

/**
 * GET /api/bus — what a bus reader shows: its bus, the children on its routes (first name, surname initial, stop, and
 * card numbers for taps without signal), the driver's and escort's cards, and the trip running now. No phone numbers.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req, { bus: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "transport"))) {
    return NextResponse.json({ error: "Transport isn't switched on for this school." }, { status: 403 });
  }
  const data = await busBoot(db, auth.device);
  if (!data) return NextResponse.json({ error: "This reader's bus no longer exists. Ask the school admin." }, { status: 403 });
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
