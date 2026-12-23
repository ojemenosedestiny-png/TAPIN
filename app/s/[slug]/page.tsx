import type { Metadata } from "next";
import { Suspense } from "react";
import { brandBySlug } from "@/lib/brand-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolChooser } from "@/components/auth/school-chooser";
import { SchoolSite } from "@/components/website/school-site";
import { publicSite } from "@/lib/website-server";
import { applyInfo } from "@/lib/admissions-server";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ choose?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const brand = await brandBySlug((await params).slug);
  if (!brand) return { title: "Sign in" };
  const site = brand.kind === "school" ? await publicSite(createAdminClient(), brand.id) : null;
  if (!site) return { title: { absolute: `Sign in · ${brand.name}` } };
  return { title: { absolute: brand.name }, description: site.content.heroText ?? brand.motto ?? undefined };
}

async function Front({ params, searchParams }: Props) {
  const { slug } = await params;
  const brand = await brandBySlug(slug);
  const db = createAdminClient();
  const site = brand?.kind === "school" ? await publicSite(db, brand.id) : null;
  // Not published (or the module is off): the address shows the sign-in buttons, exactly as before.
  if (!brand || !site) return <SchoolChooser slug={slug} choose={(await searchParams).choose === "1"} />;
  const apply = await applyInfo(db, brand.id);
  return (
    <>
      <BrandStyle brand={brand} />
      <SchoolSite brand={brand} data={site} applyOpen={!!apply?.open} photo={(path) => `/api/site-photo/${slug}/${path.slice(path.indexOf("/") + 1)}`} />
    </>
  );
}

/** What proxy.ts shows at a school's own address before anyone signs in: its website once published, the sign-in buttons until then. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Front {...props} /></Suspense>;
}
