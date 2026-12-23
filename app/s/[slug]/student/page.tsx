import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard, AuthFrame } from "@/components/auth/auth-ui";
import { brandBySlug } from "@/lib/brand-server";
import { StudentSignIn } from "./student-sign-in";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ laptop?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const brand = await brandBySlug((await params).slug);
  return { title: brand ? { absolute: `Student sign-in · ${brand.name}` } : "Student sign-in", robots: { index: false, follow: false } };
}

async function Branded({ params, searchParams }: Props) {
  const brand = await brandBySlug((await params).slug);
  if (brand?.kind !== "school") redirect("/login");
  const setup = (await searchParams).laptop === "1";
  return (
    <AuthFrame brand={brand} title="Welcome back" subtitle="Students: sign in to your day." footer={
      <p className="mt-6 text-center text-sm"><Link href="/signin?choose=1" className="font-medium text-royal hover:underline">Not a student? Choose another sign-in</Link></p>
    }>
      <AuthCard><StudentSignIn setup={setup} /></AuthCard>
    </AuthFrame>
  );
}

/** What proxy.ts shows for /student on a school's own address, before anyone signs in. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Branded {...props} /></Suspense>;
}
