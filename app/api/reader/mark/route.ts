import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { markStudent } from "@/lib/class-reader-server";
import { TEACHER_MARKS, type TeacherMark } from "@/lib/class-reader";

const body = z.object({ student_id: z.uuid(), mark: z.enum(TEACHER_MARKS as [string, ...string[]]) });

/** POST /api/reader/mark — the teacher marks a child of this class "with me", "sick bay", "excused" or "absent". */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { reader: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "class_mode"))) {
    return NextResponse.json({ error: "Class readers aren't switched on for this school." }, { status: 403 });
  }
  const r = await markStudent(db, auth.device, parsed.data.student_id, parsed.data.mark as TeacherMark);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
