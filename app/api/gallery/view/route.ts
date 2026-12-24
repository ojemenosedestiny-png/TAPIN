import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyItem } from "@/lib/gallery-link";
import { viewItem } from "@/lib/gallery-server";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";

/**
 * GET /api/gallery/view?i&g&v&e&sig — one album item for one guardian, through a link that works for five minutes.
 * The guardian's right to see it is checked again on every view. Photos come from here (watermarked when the album's
 * downloads are off); videos go to a 5-minute storage link. Never cached; no names in errors or logs.
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const q = { i: p.get("i") ?? "", g: p.get("g") ?? "", v: p.get("v") ?? "", e: p.get("e") ?? "", sig: p.get("sig") ?? "" };
  if (!verifyItem(q)) return new NextResponse("This link has expired. Open the page again.", { status: 403 });
  if (!(await checkRateLimitShared(`gallery-view:${q.g}`, { max: 1500, windowMs: 60 * 60_000 })).ok) return new NextResponse("Too many views. Try later.", { status: 429 });
  const r = await viewItem(createAdminClient(), q.i, q.g, q.v).catch((e) => { console.error("gallery view failed", (e as Error).name); return null; });
  if (!r) return new NextResponse("Not available.", { status: 404 });
  if (r.kind === "redirect") return NextResponse.redirect(r.url, { status: 302, headers: { "Cache-Control": "private, no-store" } });
  const disposition = r.filename ? `attachment; filename="${r.filename.replace(/"/g, "")}"` : "inline";
  return new NextResponse(new Uint8Array(r.data), {
    headers: { "Content-Type": r.mime, "Cache-Control": "private, no-store", "Content-Disposition": disposition, "X-Robots-Tag": "noindex" },
  });
}
