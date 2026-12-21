import { createAdminClient } from "@/lib/supabase/admin";
import { isSlug } from "@/lib/school-site";

/** A school's logo for its sign-in page. The photo bucket is private, so only this one file is passed on. */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const none = new Response(null, { status: 404 });
  if (!isSlug(slug)) return none;
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("id, logo_url").eq("slug", slug).maybeSingle();
  const path = school?.logo_url as string | null | undefined;
  // Never anything but the logo file in the school's own folder.
  if (!school || !path?.startsWith(`${school.id}/`) || !/^logo-\d{10,16}\.png$/.test(path.slice(school.id.length + 1))) return none;
  const { data: file } = await db.storage.from("photos").download(path);
  if (!file) return none;
  return new Response(file, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=3600, s-maxage=86400" } });
}
