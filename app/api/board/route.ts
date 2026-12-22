import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { featureOff } from "@/lib/feature-guard";
import { boardPayload } from "@/lib/lesson-loop-server";
import { boardEnd, boardStart } from "@/lib/board-server";

const noStore = { "Cache-Control": "no-store" };

/** GET /api/board?classroom=<id> — what this classroom's board shows. The board's token must belong to that room. */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req, { board: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const room = req.nextUrl.searchParams.get("classroom");
  const d = auth.device;
  if (!d.classroomId || !d.boardChannel || room !== d.classroomId) {
    return NextResponse.json({ error: "This board belongs to another classroom. Open its own /board address." }, { status: 403 });
  }
  const db = createAdminClient();
  const off = await featureOff(db, d.school.id, "lesson_loop");
  if (off) return off;
  const body = await boardPayload(db, { school: d.school, classroomId: d.classroomId, boardChannel: d.boardChannel });
  if (!body) return NextResponse.json({ error: "This classroom no longer exists." }, { status: 404 });
  return NextResponse.json(body, { headers: noStore });
}

const post = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), classroom: z.uuid(), staff_id: z.uuid(), pin: z.string().max(12) }),
  z.object({
    action: z.literal("end"), classroom: z.uuid(), pin: z.string().max(12),
    coverage: z.enum(["full", "partial", "none"]), coverage_note: z.string().max(400).nullish(),
  }),
]);

/** POST /api/board — the teacher starts their timetabled lesson on the board, or ends it, with their staff PIN. */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { board: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = post.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const d = auth.device;
  if (!d.classroomId || parsed.data.classroom !== d.classroomId) return NextResponse.json({ error: "This board belongs to another classroom." }, { status: 403 });
  const db = createAdminClient();
  const off = await featureOff(db, d.school.id, "lesson_loop");
  if (off) return off;
  const r = parsed.data.action === "start"
    ? await boardStart(db, d, { staffId: parsed.data.staff_id, pin: parsed.data.pin })
    : await boardEnd(db, d, { pin: parsed.data.pin, coverage: parsed.data.coverage, coverageNote: parsed.data.coverage_note ?? null });
  return r.ok ? NextResponse.json({ ok: true }, { headers: noStore }) : NextResponse.json({ error: r.error }, { status: r.status ?? 400, headers: noStore });
}
