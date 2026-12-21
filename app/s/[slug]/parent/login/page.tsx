import type { Metadata } from "next";
import { Suspense } from "react";
import { ParentLoginView } from "@/app/parent/login/parent-login-view";
import { brandBySlug } from "@/lib/brand-server";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const brand = await brandBySlug((await params).slug);
  return { title: brand ? { absolute: `Parents · ${brand.name}` } : "Parents" };
}

async function Branded({ params }: Props) {
  return <ParentLoginView brand={await brandBySlug((await params).slug)} />;
}

/** What proxy.ts shows for /parent/login on a school's own address. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Branded {...props} /></Suspense>;
}
