import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { LoginView, type SearchParams } from "@/app/(auth)/login/login-view";
import { brandBySlug } from "@/lib/brand-server";
import { GROUP_TEXT, isSignInGroup } from "@/lib/auth/sign-in-pages";

type Props = { params: Promise<{ slug: string; group: string }>; searchParams: SearchParams };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, group } = await params;
  const brand = await brandBySlug(slug);
  const heading = isSignInGroup(group) ? GROUP_TEXT[group].heading : "Sign in";
  return { title: brand ? { absolute: `${heading} · ${brand.name}` } : heading };
}

async function Branded({ params, searchParams }: Props) {
  const { slug, group } = await params;
  if (!isSignInGroup(group)) notFound();
  const brand = await brandBySlug(slug);
  if (brand?.kind !== "school") redirect("/login"); // offices and churches have one sign-in page
  return <LoginView brand={brand} searchParams={searchParams} group={group} />;
}

/** What proxy.ts shows for /director, /staff and /teacher on a school's own address, before anyone signs in. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Branded {...props} /></Suspense>;
}
