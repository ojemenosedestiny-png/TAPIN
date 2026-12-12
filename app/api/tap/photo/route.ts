import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { MAX_PHOTO_CHARS } from "@/lib/staff-security";
import { saveTapPhoto } from "@/lib/tap-photos-server";

const schema = z.object({
  client_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  // A JPEG data URL from the kiosk camera, or "" when the camera couldn't take one (the alert then goes without it).
  photo: z.string().max(MAX_PHOTO_CHARS),
});

/**
 * POST /api/tap/photo { client_id, photo } — the photo the kiosk took at one of its own taps (sent just after
 * the tap, or after an offline tap syncs). Kept only for a child with photo consent, or the adult at pickup.
 * Never blocks anything: the tap is already recorded, and the parent's alert goes either way.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { device } = auth;
  if (!(await checkRateLimitShared(`tap-photo:${device.id}`, { max: 600, windowMs: 10 * 60_000 })).ok) {
    return NextResponse.json({ error: "Too many photos." }, { status: 429 });
  }
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid photo." }, { status: 400 });
  const result = await saveTapPhoto(createAdminClient(), device, parsed.data.client_id, parsed.data.photo);
  // no_tap: the tap hasn't arrived (yet); the kiosk may try again once it has.
  return NextResponse.json({ result }, { status: result === "no_tap" ? 404 : 200, headers: { "Cache-Control": "no-store" } });
}
