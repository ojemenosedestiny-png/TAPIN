import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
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
    <main id="main" className="canvas flex min-h-dvh items-center justify-center px-4 py-12">
      <BrandStyle brand={brand} />
      <div className="motion-rise w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <SchoolLogo brand={brand} className="size-16" />
          <p className="mt-4 font-heading text-lg font-semibold leading-tight text-ink">{brand.name}</p>
          <h1 className="mt-6 text-3xl font-semibold text-ink">Student sign-in</h1>
        </div>
        <div className="surface rounded-xl p-6 shadow-sm"><StudentSignIn setup={setup} /></div>
        <p className="mt-6 text-center text-sm"><Link href="/?choose=1" className="text-muted-foreground hover:text-ink hover:underline">Not a student? Choose another sign-in</Link></p>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}

/** What proxy.ts shows for /student on a school's own address, before anyone signs in. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Branded {...props} /></Suspense>;
}
