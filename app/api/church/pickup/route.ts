import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { churchDesk } from "@/lib/church-desk-auth";
import { CARD_OR_PASS } from "@/lib/church-desk";
import { askPickup } from "@/lib/church-pickup-server";

const worker = z.string().uuid();
const uid = z.string().regex(/^[0-9A-F]{8,20}$/);
const body = z.discriminatedUnion("by", [
  z.object({ by: z.literal("card"), worker, uid }),
  z.object({ by: z.literal("phone"), worker, phone: z.string().max(20) }),
  z.object({ by: z.literal("otp"), worker, pickup: z.string().uuid(), otp: z.string().max(10) }),
  z.object({ by: z.literal("code"), worker, code: z.string().max(10) }),
  z.object({ by: z.literal("qr"), worker, text: z.string().max(200) }),
  z.object({ by: z.literal("mismatch"), worker, pickup: z.string().uuid().nullable(), uid: z.string().regex(CARD_OR_PASS).nullable() }),
]);

/** POST /api/church/pickup: who is collecting? Answers with the children they may take, or Do not release. */
export async function POST(req: NextRequest) {
  const desk = await churchDesk(req);
  if (!desk.ok) return desk.res;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  try {
    return NextResponse.json(await askPickup(desk.db, desk.device, parsed.data.worker, parsed.data), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error((e as Error).message);
    return NextResponse.json({ error: "Could not check who is collecting." }, { status: 503 });
  }
}
