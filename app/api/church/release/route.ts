import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { resolveTapTime } from "@/lib/attendance";
import { processOutbox } from "@/lib/alerts";
import { runAfter } from "@/lib/background";
import { churchDesk } from "@/lib/church-desk-auth";
import { releaseChildren } from "@/lib/church-pickup-server";
import { CARD_OR_PASS, FAMILY_CODE } from "@/lib/church-desk";

const body = z.object({
  worker: z.string().uuid(),
  pickup: z.string().uuid().nullable(),
  uid: z.string().regex(CARD_OR_PASS).nullable(),
  at: z.string().max(40),
  /** The children left while the tablet had no internet. */
  offline: z.boolean(),
  items: z.array(z.object({ child_id: z.string().uuid(), code: z.string().regex(FAMILY_CODE) })).min(1).max(30),
});

/** POST /api/church/release: a signed-in worker checked the wristbands and pressed Release. Safe to send twice. */
export async function POST(req: NextRequest) {
  const desk = await churchDesk(req);
  if (!desk.ok) return desk.res;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid release." }, { status: 400 });
  const now = new Date();
  const when = parsed.data.offline ? resolveTapTime(parsed.data.at, now) : { ok: true as const, at: now };
  if (!when.ok && when.reason !== "future_time") return NextResponse.json({ error: "This release is too old to save." }, { status: 422 });
  try {
    const result = await releaseChildren(desk.db, desk.device, parsed.data, when.ok ? when.at : now);
    // A saved release the server can't tie to a worker or a pickup can never be taken.
    if (parsed.data.offline && result.result !== "ok") return NextResponse.json({ error: "This release can't be saved." }, { status: 422 });
    runAfter("church pickup messages", () => processOutbox(desk.db, { limit: 20, schoolId: desk.device.school.id }));
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error((e as Error).message);
    return NextResponse.json({ error: "Could not save the release." }, { status: 503 });
  }
}
