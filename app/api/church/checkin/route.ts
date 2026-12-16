import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { resolveTapTime } from "@/lib/attendance";
import { processOutbox } from "@/lib/alerts";
import { runAfter } from "@/lib/background";
import { churchDesk } from "@/lib/church-desk-auth";
import { checkIn } from "@/lib/church-desk-server";
import { CARD_OR_PASS, FAMILY_CODE } from "@/lib/church-desk";

const body = z.object({
  service_id: z.string().uuid(),
  date: z.string().refine((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T12:00:00Z`).toJSON()?.slice(0, 10) === d),
  uid: z.string().regex(CARD_OR_PASS),
  at: z.string().max(40),
  /** The wristbands were printed without the server (offline), so their codes are already on the children. */
  printed: z.boolean(),
  items: z.array(z.object({ child_id: z.string().uuid(), client_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), code: z.string().regex(FAMILY_CODE) })).min(1).max(30),
});

/** POST /api/church/checkin: one tap of a family card checks in the chosen children. Safe to send twice. */
export async function POST(req: NextRequest) {
  const desk = await churchDesk(req);
  if (!desk.ok) return desk.res;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid check-in." }, { status: 400 });
  // With a connection it is now, whatever the tablet's clock says. Saved check-ins keep their own time; one from a
  // clock that runs fast counts as now.
  const now = new Date();
  const when = parsed.data.printed ? resolveTapTime(parsed.data.at, now) : { ok: true as const, at: now };
  if (!when.ok && when.reason !== "future_time") return NextResponse.json({ error: "This check-in is too old to save." }, { status: 422 });
  const at = when.ok ? when.at : now;
  try {
    const result = await checkIn(desk.db, desk.device.school, desk.device.id, parsed.data, at);
    runAfter("church check-in messages", () => processOutbox(desk.db, { limit: 20, schoolId: desk.device.school.id }));
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error((e as Error).message);
    return NextResponse.json({ error: "Could not save the check-in." }, { status: 503 });
  }
}
