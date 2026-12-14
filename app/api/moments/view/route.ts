import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyView } from "@/lib/moments";
import { viewCopy } from "@/lib/moments-server";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";

/**
 * GET /api/moments/view?m&s&g&e&sig — one child's copy of a Moment for one guardian, through a link that works for
 * five minutes, watermarked with the parent's first name and the date. Never cached; no names in errors or logs.
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const q = { m: p.get("m") ?? "", s: p.get("s") ?? "", g: p.get("g") ?? "", e: p.get("e") ?? "", sig: p.get("sig") ?? "" };
  if (!verifyView(q)) return new NextResponse("This link has expired. Open the page again.", { status: 403 });
  if (!(await checkRateLimitShared(`moment-view:${q.g}`, { max: 120, windowMs: 60 * 60_000 })).ok) return new NextResponse("Too many views. Try later.", { status: 429 });
  const img = await viewCopy(createAdminClient(), { momentId: q.m, studentId: q.s, guardianId: q.g }).catch((e) => { console.error("moment view failed", (e as Error).name); return null; });
  if (!img) return new NextResponse("Not available.", { status: 404 });
  return new NextResponse(new Uint8Array(img), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "Content-Disposition": "inline", "X-Robots-Tag": "noindex" },
  });
}
