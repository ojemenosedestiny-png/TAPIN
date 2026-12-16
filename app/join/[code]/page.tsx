import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { JOIN_CODE } from "@/lib/church";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { Skeleton } from "@/components/ui/skeleton";
import { FamilyForm } from "@/components/church/family-form";
import { submitFamily } from "../actions";

export const metadata: Metadata = { title: "Register your family", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = Promise<{ code: string }>;

async function Register({ params }: { params: Params }) {
  await connection();
  const { code } = await params;
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const allowed = (await checkRateLimitShared(`join-page:${ip}`, { max: 400, windowMs: 60 * 60_000 })).ok;
  const db = createAdminClient();
  const { data } = allowed && JOIN_CODE.test(code)
    ? await db.from("church_settings").select("school_id, join_open, schools(name)").eq("join_code", code).maybeSingle()
    : { data: null };
  const name = (data?.schools as unknown as { name: string } | null | undefined)?.name;
  if (!data?.join_open || !name || !(await schoolHas(db, data.school_id, "church_checkin"))) {
    return (
      <div className="surface rounded-2xl p-6 text-center sm:p-8">
        <h1 className="font-heading text-xl font-semibold text-ink">This form isn&apos;t open</h1>
        <p className="mt-2 text-muted-foreground">Please ask at the church&apos;s welcome desk.</p>
      </div>
    );
  }
  return (
    <>
      <h1 className="font-heading text-[28px] font-semibold leading-tight text-ink">Register your family</h1>
      <p className="mb-6 mt-2 text-muted-foreground">{name} uses these details to check your children in and give them back only to you. You do this once.</p>
      <FamilyForm action={submitFamily} submitLabel="Send to the welcome desk" publicForm churchName={name} hidden={{ code }} />
    </>
  );
}

export default function JoinPage({ params }: { params: Params }) {
  return (
    <main id="main" className="min-h-dvh bg-background px-4 py-10">
      <div className="mx-auto max-w-xl">
        <Suspense fallback={<Skeleton className="h-[480px] w-full rounded-2xl" />}><Register params={params} /></Suspense>
      </div>
    </main>
  );
}
