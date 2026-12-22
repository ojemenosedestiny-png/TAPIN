import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { BrandStyle } from "@/components/brand/school-brand";
import { PoweredBy } from "@/components/brand/powered-by";
import { siteSchool } from "@/lib/brand-server";
import { PENDING_COOKIE, pendingSignIn } from "@/lib/auth/whatsapp-code";
import { createAdminClient } from "@/lib/supabase/admin";
import { CodeForm } from "./code-form";

export const metadata: Metadata = { title: "Your sign-in code", robots: { index: false, follow: false } };

async function Gate() {
  const pending = await pendingSignIn(createAdminClient(), (await cookies()).get(PENDING_COOKIE)?.value);
  if (!pending) redirect("/login");
  return <><BrandStyle brand={await siteSchool()} /><CodeForm tail={pending.tail} /></>;
}

/** Second step for people who turned on two-step sign-in by WhatsApp: no session exists until the code is right. */
export default function CodePage() {
  return (
    <main id="main" className="canvas flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="motion-rise w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground"><MessageCircle className="size-7" aria-hidden /></span>
          <h1 className="mt-4 text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">Enter your code</h1>
          <p className="mt-1 text-sm text-muted-foreground">We sent a 6-digit code to your WhatsApp. It lasts 10 minutes.</p>
        </div>
        <div className="surface rounded-xl p-6 shadow-sm"><Suspense fallback={<div className="h-40" aria-busy="true" />}><Gate /></Suspense></div>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}
