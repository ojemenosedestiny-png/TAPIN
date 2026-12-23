import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { endTrip, startTrip } from "@/lib/transport-server";

const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), client_id: clientId, direction: z.enum(["to_school", "home"]), staff_uid: z.string().min(8).max(40), at: z.iso.datetime({ offset: true }), offline: z.boolean().optional().default(false) }),
  z.object({ action: z.literal("end"), client_id: clientId, at: z.iso.datetime({ offset: true }), offline: z.boolean().optional().default(false) }),
]);

/** POST /api/bus/trip — start a trip (the escort's staff card) or end one (children still tapped on raise the alarm). */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { bus: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "transport"))) {
    return NextResponse.json({ error: "Transport isn't switched on for this school." }, { status: 403 });
  }
  const b = parsed.data;
  try {
    const r = b.action === "start"
      ? await startTrip(db, auth.device, { clientId: b.client_id, direction: b.direction, startedAt: new Date(b.at), staffUid: b.staff_uid, offline: b.offline })
      : await endTrip(db, auth.device, { clientId: b.client_id, endedAt: new Date(b.at), offline: b.offline });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 422 });
    return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("bus trip", (e as Error).message);
    return NextResponse.json({ error: "Couldn't save the trip." }, { status: 500 });
  }
}
