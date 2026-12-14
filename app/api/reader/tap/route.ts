import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { readerTap } from "@/lib/class-reader-server";
import { OUT_REASONS, type OutReason } from "@/lib/class-reader";

const body = z.object({
  uid: z.string().min(8).max(40),
  client_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  tapped_at: z.iso.datetime({ offset: true }).optional(),
  offline: z.boolean().optional().default(false),
  /** Set when the child chose why they're leaving the lesson. */
  out_reason: z.enum(OUT_REASONS as [string, ...string[]]).nullish(),
});

/** POST /api/reader/tap — a card on the class reader: a student tapping in or out (with a reason), or a teacher (start or end a lesson). */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { reader: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid tap." }, { status: 400 });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "class_mode"))) {
    return NextResponse.json({ error: "Class readers aren't switched on for this school." }, { status: 403 });
  }
  const { uid, client_id, tapped_at, offline, out_reason } = parsed.data;
  try {
    const result = await readerTap(db, auth.device, { uid, clientId: client_id, tappedAt: tapped_at ? new Date(tapped_at) : new Date(), offline, outReason: (out_reason ?? null) as OutReason | null });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("reader tap", (e as Error).message);
    return NextResponse.json({ error: "Couldn't record the tap." }, { status: 500 });
  }
}
