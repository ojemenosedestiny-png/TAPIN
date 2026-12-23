import type { Metadata } from "next";
import Link from "next/link";
import { ExternalLink, Eye } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadContent, loadPosts } from "@/lib/website-server";
import { missingForPublish, photoFile } from "@/lib/website";
import { schoolAddress } from "@/lib/school-site";
import { PageHeader } from "@/components/dashboard/page-header";
import { ContentForm, Gallery, Posts, PublishCard, SinglePhoto } from "./forms";

export const metadata: Metadata = { title: "Website" };

export default async function WebsitePage() {
  const user = await requireSchoolArea("website");
  await requireFeature(user.schoolId, "website");
  const db = createAdminClient();
  const [c, posts, { data: school }] = await Promise.all([
    loadContent(db, user.schoolId), loadPosts(db, user.schoolId), db.from("schools").select("slug").eq("id", user.schoolId).single(),
  ]);
  const slug = school?.slug as string | null;
  if (!slug) {
    return (
      <>
        <PageHeader title="Website" description="Your school's own website at its TapIn address." />
        <div className="surface max-w-2xl rounded-xl p-6 text-sm text-muted-foreground">Your school doesn&apos;t have a TapIn address yet. Ask TapIn to set one up, then come back here to write your website.</div>
      </>
    );
  }
  const url = (file: string | null) => (file ? `/api/site-photo/${slug}/${file}?preview=1` : null);
  const hero = photoFile(user.schoolId, c.heroPhoto), about = photoFile(user.schoolId, c.aboutPhoto);
  const address = schoolAddress(slug);
  return (
    <>
      <PageHeader title="Website" description={`Your school's own website at ${address}. Write it here, preview it, then publish.`}>
        <div className="flex gap-2">
          <Link href="/website/preview" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium text-ink hover:bg-muted"><Eye className="size-4" aria-hidden /> Preview</Link>
          {c.published && <a href={`https://${address}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium text-ink hover:bg-muted"><ExternalLink className="size-4" aria-hidden /> Open</a>}
        </div>
      </PageHeader>
      <div className="max-w-4xl space-y-6">
        <PublishCard published={c.published} missing={missingForPublish(c)} address={address} />
        <ContentForm c={c} />
        <SinglePhoto slot="hero" title="Main photo" note="The big photo on the front of the site: your building, grounds or a school event." url={url(hero)} file={hero} />
        <SinglePhoto slot="about" title="About photo" note="Shown next to your story." url={url(about)} file={about} />
        <Gallery photos={c.gallery.map((g) => ({ file: photoFile(user.schoolId, g.path)!, url: url(photoFile(user.schoolId, g.path))!, caption: g.caption })).filter((g) => g.file)} />
        <Posts posts={posts} />
      </div>
    </>
  );
}
