import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { churchDesk } from "@/lib/church-desk-auth";
import { signInWorker, signOutWorker } from "@/lib/church-pickup-server";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";

const body = z.object({ uid: z.string().regex(/^[0-9A-F]{8,20}$/), pin: z.string().regex(/^\d{4}$/).optional() });

/** POST /api/church/worker { uid, pin? }: a children's church worker signs in to release children. */
export async function POST(req: NextRequest) {
  const desk = await churchDesk(req);
  if (!desk.ok) return desk.res;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid sign-in." }, { status: 400 });
  if (!(await checkRateLimitShared(`church-worker:${desk.device.id}`, { max: 60, windowMs: 10 * 60_000 })).ok) {
    return NextResponse.json({ result: "no", error: "Too many tries on this tablet. Wait a few minutes." });
  }
  try {
    return NextResponse.json(await signInWorker(desk.db, desk.device, parsed.data.uid, parsed.data.pin), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error((e as Error).message);
    return NextResponse.json({ error: "Could not sign in." }, { status: 503 });
  }
}

/** DELETE /api/church/worker { worker }: "Finish pickup". */
export async function DELETE(req: NextRequest) {
  const desk = await churchDesk(req);
  if (!desk.ok) return desk.res;
  const parsed = z.object({ worker: z.string().uuid() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  await signOutWorker(desk.db, desk.device, parsed.data.worker);
  return NextResponse.json({ ok: true });
}
