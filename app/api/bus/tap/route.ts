import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { busTap } from "@/lib/transport-server";

const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const body = z.object({
  uid: z.string().min(8).max(40),
  client_id: clientId,
  trip: clientId,
  tapped_at: z.iso.datetime({ offset: true }).optional(),
  offline: z.boolean().optional().default(false),
});

/** POST /api/bus/tap — a card on the bus reader: a child getting on or off. 409 when the trip isn't saved yet (send it first). */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { bus: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid tap." }, { status: 400 });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "transport"))) {
    return NextResponse.json({ error: "Transport isn't switched on for this school." }, { status: 403 });
  }
  const { uid, client_id, trip, tapped_at, offline } = parsed.data;
  try {
    const r = await busTap(db, auth.device, { uid, clientId: client_id, tripClientId: trip, tappedAt: tapped_at ? new Date(tapped_at) : new Date(), offline });
    if (r.kind === "no_trip") return NextResponse.json({ ...r, error: "Start a trip first." }, { status: 409 });
    return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("bus tap", (e as Error).message);
    return NextResponse.json({ error: "Couldn't record the tap." }, { status: 500 });
  }
}
