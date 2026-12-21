/** Reads a school's look (server only). */
import { cache } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isColour, type SchoolBrand } from "@/lib/brand";
import { SCHOOL_HEADER, isSlug } from "@/lib/school-site";

async function load(column: "id" | "slug", value: string): Promise<SchoolBrand | null> {
  await connection(); // only for a real visit: a lookup started while Next.js prepares a page ahead of time is cut off
  // Only what a sign-in page may show to anyone: never add private columns here.
  const { data, error } = await createAdminClient().from("schools").select("id, slug, name, kind, motto, phone, logo_url, primary_color, accent_color").eq(column, value).maybeSingle();
  if (error) console.error("school brand", error.code || error.message); // a missing look must never stop anyone working
  if (!data) return null;
  const version = /logo-(\d+)\.png$/.exec(data.logo_url ?? "")?.[1];
  return {
    id: data.id, slug: data.slug, name: data.name, kind: data.kind, motto: data.motto, phone: data.phone,
    logo: data.slug && data.logo_url ? `/api/school-logo/${data.slug}?v=${version ?? 1}` : null,
    primary: isColour(data.primary_color) ? data.primary_color : null,
    accent: isColour(data.accent_color) ? data.accent_color : null,
  };
}

export const brandBySlug = cache(async (slug: string) => (isSlug(slug) ? load("slug", slug) : null));
export const brandById = cache(async (id: string) => load("id", id));

/** The school whose own address this request came to, or null on TapIn's address. */
export async function siteSchool(): Promise<SchoolBrand | null> {
  const slug = (await headers()).get(SCHOOL_HEADER);
  return slug ? brandBySlug(slug) : null;
}
