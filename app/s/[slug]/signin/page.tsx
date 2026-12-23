import type { Metadata } from "next";
import { Suspense } from "react";
import { brandBySlug } from "@/lib/brand-server";
import { SchoolChooser } from "@/components/auth/school-chooser";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ choose?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const brand = await brandBySlug((await params).slug);
  return { title: brand ? { absolute: `Sign in · ${brand.name}` } : "Sign in" };
}

async function Chooser({ params, searchParams }: Props) {
  return <SchoolChooser slug={(await params).slug} choose={(await searchParams).choose === "1"} />;
}

/** A school address's /signin (proxy.ts): a button for each way in. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Chooser {...props} /></Suspense>;
}
