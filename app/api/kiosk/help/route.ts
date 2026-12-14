import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { createHelpRequest } from "@/lib/safety-server";
import { HELP_AFTER_TAP_MS, HELP_WORDS, type HelpWord } from "@/lib/safety";

const body = z.object({
  tap_id: z.number().int().positive(),
  word: z.enum(HELP_WORDS as [string, ...string[]]).nullish(),
  client_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
});

/**
 * POST /api/kiosk/help — "I need to talk" on the gate kiosk, quoting the child's own tap just made on this kiosk.
 * The answer is the same whatever happens, so the screen looks like any other tap. No details in logs.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: true });
  const db = createAdminClient();
  const { data: tap } = await db.from("tap_events").select("holder_type, holder_id, received_at").eq("id", parsed.data.tap_id)
    .eq("device_id", auth.device.id).eq("school_id", auth.device.school.id).maybeSingle();
  if (!tap || tap.holder_type !== "student" || !tap.holder_id || Date.now() - Date.parse(tap.received_at as string) > HELP_AFTER_TAP_MS) return NextResponse.json({ ok: true });
  const { data: st } = await db.from("students").select("class_id").eq("id", tap.holder_id).maybeSingle();
  try {
    await createHelpRequest(db, {
      schoolId: auth.device.school.id, studentId: tap.holder_id as string, classId: (st?.class_id as string | null) ?? null, deviceId: auth.device.id,
      deviceName: auth.device.name || "Gate kiosk", source: "gate", word: (parsed.data.word ?? null) as HelpWord | null,
      clientId: parsed.data.client_id, tz: auth.device.school.timezone,
    });
  } catch (e) { console.error("help request failed", (e as Error).message); return NextResponse.json({ ok: false }, { status: 503 }); }
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
