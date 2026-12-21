import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginView, type SearchParams } from "@/app/(auth)/login/login-view";
import { brandBySlug } from "@/lib/brand-server";

type Props = { params: Promise<{ slug: string }>; searchParams: SearchParams };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const brand = await brandBySlug((await params).slug);
  return { title: brand ? { absolute: `Sign in · ${brand.name}` } : "Sign in" };
}

async function Branded({ params, searchParams }: Props) {
  return <LoginView brand={await brandBySlug((await params).slug)} searchParams={searchParams} />;
}

/** What proxy.ts shows for /login on a school's own address. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Branded {...props} /></Suspense>;
}
