import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyStaffTap } from "@/lib/class-reader-server";
import { reportIncident } from "@/lib/incidents-server";
import { INCIDENT_ROLES, INCIDENT_TYPES, type IncidentRole, type IncidentType } from "@/lib/safety";

const body = z.object({
  token: z.string().max(200),
  type: z.enum(INCIDENT_TYPES as [string, ...string[]]),
  place: z.string().trim().min(2).max(80),
  note: z.string().trim().max(1000).nullish(),
  people: z.array(z.object({ student_id: z.uuid(), role: z.enum(INCIDENT_ROLES as [string, ...string[]]) })).min(1).max(12),
});

/** POST /api/reader/incident — a teacher (proved by their card tap) reports an incident from the class reader. */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { reader: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose the children and what happened." }, { status: 400 });
  const staffId = verifyStaffTap(parsed.data.token, auth.device.id);
  if (!staffId) return NextResponse.json({ error: "That took too long. Please tap your card again." }, { status: 409 });
  const r = await reportIncident(createAdminClient(), {
    schoolId: auth.device.school.id, type: parsed.data.type as IncidentType, place: parsed.data.place, happenedAt: new Date(), note: parsed.data.note || null,
    people: parsed.data.people.map((p) => ({ studentId: p.student_id, role: p.role as IncidentRole })),
    source: "class_reader", reportedByStaff: staffId, deviceId: auth.device.id,
  });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
