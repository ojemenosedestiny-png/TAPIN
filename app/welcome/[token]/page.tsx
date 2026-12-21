import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import { Button } from "@/components/ui/button";
import { brandById } from "@/lib/brand-server";
import { openInvite } from "@/lib/invites";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { WelcomeForm } from "./welcome-form";
import { myMemberships } from "@/lib/team";
import { pickRole } from "@/lib/auth/sign-in-pages";
import { roleLabel } from "@/lib/auth/roles";

export const metadata: Metadata = { title: "Choose your password", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = Promise<{ token: string }>;

async function Welcome({ params }: { params: Params }) {
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const { token } = await params;
  const allowed = (await checkRateLimitShared(`invite-open:${ip}`, { max: 60, windowMs: 60 * 60_000 })).ok;
  const invite = allowed ? await openInvite(createAdminClient(), token) : null;
  if (!invite) {
    return (
      <div className="text-center">
        <Logo className="mx-auto size-14" />
        <h1 className="mt-4 text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">This link no longer works</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">It has been used, or it is too old. If you have already chosen a password, sign in. If not, ask whoever added you for a new link.</p>
        <Button asChild className="mt-6"><Link href="/login">Go to sign in</Link></Button>
      </div>
    );
  }
  const db = createAdminClient();
  const [brand, roles] = await Promise.all([brandById(invite.schoolId), myMemberships(db, invite.userId)]);
  const role = pickRole(roles.filter((m) => m.schoolId === invite.schoolId));
  return (
    <>
      <BrandStyle brand={brand} />
      <div className="mb-8 flex flex-col items-center text-center">
        {brand?.logo ? <SchoolLogo brand={brand} className="size-16" /> : <Logo className="size-14" />}
        <h1 className="mt-4 text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">Welcome, {invite.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{role ? `Your ${roleLabel(role.role, role.kind, role.title)} account at ` : ""}{invite.school}</p>
      </div>
      <div className="surface rounded-xl p-6 shadow-sm"><WelcomeForm token={token} email={invite.email} /></div>
    </>
  );
}

/** The personal link everyone added to a school gets: they choose their password and land on their own page. */
export default function WelcomePage({ params }: { params: Params }) {
  return (
    <main id="main" className="canvas flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="motion-rise w-full max-w-sm">
        <Suspense fallback={<div className="h-96" aria-busy="true" />}><Welcome params={params} /></Suspense>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}
