import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";

/** One active card, as the kiosk keeps it on the device to show a tap instantly. */
export type RosterEntry = {
  uid: string;
  type: "student" | "staff";
  id: string;
  name: string;
  first: string;
  class: string | null;
  idNo: string | null;
  /** Storage path of the photo; a new photo gets a new path, so it doubles as the photo's version. */
  photo: string | null;
  /** Students: the parents gave photo consent, so the kiosk may snap them at a tap. */
  consent?: boolean;
};

/**
 * GET /api/kiosk/roster — the school's active cards with what the tap screen shows: name, class, admission
 * number and photo path. Sent with an ETag, so the kiosk's regular check costs nothing when nothing changed.
 * Only active cards of active people at this kiosk's own school; no phone numbers, parents or attendance.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const schoolId = auth.device.school.id;
  const db = createAdminClient();

  const [{ data: cards, error }, { data: students }, { data: staff }] = await Promise.all([
    db.from("cards").select("uid, holder_type, holder_id").eq("school_id", schoolId).eq("status", "active").limit(20_000),
    db.from("students").select("id, first_name, last_name, admission_no, photo_url, consent_at, classes(name)").eq("school_id", schoolId).eq("status", "active").limit(20_000),
    db.from("staff").select("id, name, photo_url").eq("school_id", schoolId).eq("status", "active").limit(5_000),
  ]);
  if (error) return NextResponse.json({ error: "Could not load the roster." }, { status: 500 });

  const studentOf = new Map((students ?? []).map((s) => [s.id as string, s]));
  const staffOf = new Map((staff ?? []).map((s) => [s.id as string, s]));
  const entries: RosterEntry[] = [];
  for (const c of cards ?? []) {
    if (c.holder_type === "student") {
      const s = studentOf.get(c.holder_id as string);
      if (!s) continue;
      entries.push({
        uid: c.uid as string, type: "student", id: s.id as string, name: `${s.first_name} ${s.last_name}`, first: s.first_name as string,
        class: (s.classes as unknown as { name: string } | null)?.name ?? null, idNo: (s.admission_no as string | null) ?? null, photo: (s.photo_url as string | null) ?? null,
        consent: !!s.consent_at,
      });
    } else if (c.holder_type === "staff") {
      const s = staffOf.get(c.holder_id as string);
      if (!s) continue;
      entries.push({ uid: c.uid as string, type: "staff", id: s.id as string, name: s.name as string, first: String(s.name).split(" ")[0] ?? "", class: "Staff", idNo: null, photo: (s.photo_url as string | null) ?? null });
    }
  }
  entries.sort((a, b) => a.uid.localeCompare(b.uid));

  const body = JSON.stringify({ entries });
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
  if (req.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers });
  return new NextResponse(body, { headers: { ...headers, "Content-Type": "application/json" } });
}
