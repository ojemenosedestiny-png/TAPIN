import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { PHOTO_BUCKET } from "@/lib/photos";

const body = z.object({ paths: z.array(z.string().min(3).max(300)).min(1).max(50) });

/**
 * POST /api/kiosk/photos {paths} — short-lived download links for photos the kiosk doesn't have yet, so it can
 * keep a small copy on the device. Only this school's own student and staff photos (paths start with its id).
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const prefix = `${auth.device.school.id}/`;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const paths = [...new Set(parsed.data.paths)].filter((p) =>
    p.startsWith(prefix) && !p.includes("..") && (p.startsWith(`${prefix}student/`) || p.startsWith(`${prefix}staff/`)));
  if (!paths.length) return NextResponse.json({ urls: {} });

  const { data } = await createAdminClient().storage.from(PHOTO_BUCKET).createSignedUrls(paths, 600);
  const urls: Record<string, string> = {};
  for (const s of data ?? []) if (s.path && s.signedUrl) urls[s.path] = s.signedUrl;
  return NextResponse.json({ urls }, { headers: { "Cache-Control": "no-store" } });
}
