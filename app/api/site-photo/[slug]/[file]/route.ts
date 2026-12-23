import { createAdminClient } from "@/lib/supabase/admin";
import { isSlug } from "@/lib/school-site";
import { isPhotoFile } from "@/lib/website";
import { sitePhoto } from "@/lib/website-server";
import { getCurrentUser } from "@/lib/auth/session";
import { canAccessAs } from "@/lib/auth/roles";

/**
 * A photo from a school's website. Only one the school chose for its site, only while the site is published and the
 * module is on; or, with ?preview=1, for that school's own Director or admins looking at the preview.
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string; file: string }> }) {
  const { slug, file } = await params;
  const none = new Response(null, { status: 404 });
  if (!isSlug(slug) || !isPhotoFile(file)) return none;
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("id, kind").eq("slug", slug).maybeSingle();
  if (!school || school.kind !== "school") return none;
  let preview = false;
  if (new URL(req.url).searchParams.get("preview") === "1") {
    const user = await getCurrentUser();
    preview = !!user && !user.needsMfa && user.schoolId === school.id && canAccessAs(user.role, "website", user.schoolKind);
    if (!preview) return none;
  }
  const photo = await sitePhoto(db, school.id as string, file, preview);
  if (!photo) return none;
  return new Response(photo.bytes, {
    headers: {
      "Content-Type": photo.type,
      "X-Content-Type-Options": "nosniff",
      // A photo's name changes whenever it is replaced, so the published one can be kept a while.
      "Cache-Control": preview ? "private, no-store" : "public, max-age=600, s-maxage=3600",
    },
  });
}
