import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { brandById } from "@/lib/brand-server";
import { previewSite } from "@/lib/website-server";
import { applyInfo } from "@/lib/admissions-server";
import { SchoolSite } from "@/components/website/school-site";

export const metadata: Metadata = { title: "Website preview" };

/** The school's website as visitors will see it, published or not. Links stay on this page. */
export default async function WebsitePreviewPage() {
  const user = await requireSchoolArea("website");
  await requireFeature(user.schoolId, "website");
  const db = createAdminClient();
  const [brand, data, apply] = await Promise.all([brandById(user.schoolId), previewSite(db, user.schoolId), applyInfo(db, user.schoolId)]);
  if (!brand?.slug) return <p className="text-sm text-muted-foreground">Your school doesn&apos;t have a TapIn address yet.</p>;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link href="/website" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Back to editing</Link>
        <p className="rounded-full bg-royal-light px-3 py-1 text-xs font-medium text-royal-dark dark:text-royal">{data.content.published ? "Preview of your live website" : "Preview: not published yet"}</p>
      </div>
      <div className="overflow-hidden rounded-2xl border border-border shadow-sm">
        <SchoolSite brand={brand} data={data} applyOpen={!!apply?.open} preview photo={(path) => `/api/site-photo/${brand.slug}/${path.slice(path.indexOf("/") + 1)}?preview=1`} />
      </div>
    </>
  );
}
