import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { featureOff } from "@/lib/feature-guard";
import { resolveMissing } from "@/lib/class-reader-server";

const body = z.object({ alert_id: z.uuid(), reason: z.enum(["with_me", "sick_bay"]) });

/** POST /api/reader/clear — the teacher found a missing child: "With me" or "Sick bay". Only for this reader's class. Older readers use this; newer ones send a mark (/api/reader/mark). */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { reader: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const db = createAdminClient();
  const off = await featureOff(db, auth.device.school.id, "missing_child");
  if (off) return off;
  const { data: alert } = await db.from("missing_alerts").select("id, student_id, date")
    .eq("id", parsed.data.alert_id).eq("school_id", auth.device.school.id).eq("class_id", auth.device.classId ?? "00000000-0000-0000-0000-000000000000").maybeSingle();
  if (!alert) return NextResponse.json({ error: "This alert isn't for this class." }, { status: 404 });
  const ok = await resolveMissing(db, {
    schoolId: auth.device.school.id, studentId: alert.student_id as string, date: alert.date as string, alertId: alert.id as string,
    reason: parsed.data.reason, deviceId: auth.device.id, userId: null,
  });
  return NextResponse.json({ ok }, { headers: { "Cache-Control": "no-store" } });
}
