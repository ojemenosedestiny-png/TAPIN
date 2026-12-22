import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { featureOff } from "@/lib/feature-guard";
import { endReaderLesson, lessonNotesMode, startReaderLesson, verifyStaffTap } from "@/lib/class-reader-server";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), token: z.string().max(200), subject_id: z.uuid(), class_id: z.uuid().nullish() }),
  z.object({
    action: z.literal("end"), token: z.string().max(200), note: z.string().max(400).nullish(),
    coverage: z.enum(["full", "partial", "none"]).nullish(), coverage_note: z.string().max(400).nullish(),
  }),
]);

/** POST /api/reader/lesson — after a teacher's tap on this reader (proved by the signed token, valid two minutes). */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { reader: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const staffId = verifyStaffTap(parsed.data.token, auth.device.id);
  if (!staffId) return NextResponse.json({ error: "That took too long. Please tap your card again." }, { status: 409 });
  const db = createAdminClient();
  if (parsed.data.action === "end") {
    const mode = await lessonNotesMode(db, auth.device.school.id);
    const note = parsed.data.note?.replace(/\s+/g, " ").trim() ?? "";
    if (mode === "required" && note.length < 2) return NextResponse.json({ error: "Please add a short note for parents before ending the lesson." }, { status: 400 });
    if (note.length > 200) return NextResponse.json({ error: "Keep the note under 200 characters." }, { status: 400 });
    const ended = await endReaderLesson(db, auth.device, staffId, note || null, { coverage: parsed.data.coverage ?? null, coverageNote: parsed.data.coverage_note ?? null });
    return NextResponse.json({ ok: ended }, { headers: { "Cache-Control": "no-store" } });
  }
  // Ending a lesson that is already running always works; starting one needs the feature.
  const off = await featureOff(db, auth.device.school.id, "lessons");
  if (off) return off;
  const r = await startReaderLesson(db, auth.device, staffId, parsed.data.subject_id, parsed.data.class_id ?? null);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
}
