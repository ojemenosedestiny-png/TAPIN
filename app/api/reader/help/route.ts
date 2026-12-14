import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { createHelpRequest } from "@/lib/safety-server";
import { HELP_AFTER_TAP_MS, HELP_WORDS, type HelpWord } from "@/lib/safety";

const body = z.object({
  student_id: z.uuid(),
  word: z.enum(HELP_WORDS as [string, ...string[]]).nullish(),
  client_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
});

/**
 * POST /api/reader/help — "I need to talk", pressed right after the child's own tap on this reader. The answer is
 * the same whatever happens, so the screen looks like any other tap. No details in logs.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { reader: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: true });
  const db = createAdminClient();
  // Only straight after this child's own tap on this reader.
  const { data: tap } = await db.from("class_taps").select("class_id").eq("device_id", auth.device.id).eq("student_id", parsed.data.student_id)
    .eq("source", "tap").gte("created_at", new Date(Date.now() - HELP_AFTER_TAP_MS).toISOString()).limit(1).maybeSingle();
  if (!tap) return NextResponse.json({ ok: true });
  const { data: dev } = await db.from("devices").select("name").eq("id", auth.device.id).single();
  try {
    await createHelpRequest(db, {
      schoolId: auth.device.school.id, studentId: parsed.data.student_id, classId: tap.class_id as string, deviceId: auth.device.id,
      deviceName: (dev?.name as string) ?? "Class reader", source: "class_reader", word: (parsed.data.word ?? null) as HelpWord | null,
      clientId: parsed.data.client_id, tz: auth.device.school.timezone,
    });
  } catch (e) { console.error("help request failed", (e as Error).message); return NextResponse.json({ ok: false }, { status: 503 }); }
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
