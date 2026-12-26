import type { Metadata } from "next";
import { Suspense } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { settleTopup, type TopupStatus } from "@/lib/topups-server";
import { TOPUP_REF } from "@/lib/topups";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Wallet top-up", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = Promise<{ reference: string }>;

// What the parent sees after the payment page sends them back. No names or balances here (the link could be shared);
// the receipt with the new balance goes to their WhatsApp.
const COPY: Record<TopupStatus, { title: string; body: string }> = {
  paid: { title: "Payment received", body: "The money is in your child's TapIn wallet. Your receipt with the new balance is on WhatsApp." },
  pending: { title: "Waiting for the payment", body: "The payment hasn't been confirmed yet. If you paid by transfer it can take a few minutes; you'll get a WhatsApp receipt as soon as it arrives. You can close this page." },
  failed: { title: "Payment didn't go through", body: "No money was taken. Reply 9 to TapIn on WhatsApp to get a new link." },
  cancelled: { title: "Payment cancelled", body: "No money was taken. Reply 9 to TapIn on WhatsApp whenever you'd like to top up." },
  expired: { title: "This link has expired", body: "No money was taken. Reply 9 to TapIn on WhatsApp to get a new link." },
  unapplied: { title: "Payment received", body: "We couldn't add it to the wallet because it is closed. The school has been told and will refund you." },
  unknown: { title: "Link not found", body: "Check you opened the whole link from WhatsApp, or reply 9 to TapIn to start again." },
};

async function Status({ params }: { params: Params }) {
  await connection();
  const { reference } = await params;
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const allowed = (await checkRateLimitShared(`topup-page:${ip}`, { max: 30, windowMs: 10 * 60_000 })).ok;
  const status: TopupStatus = !TOPUP_REF.test(reference) ? "unknown"
    : allowed ? (await settleTopup(createAdminClient(), reference)).status : "pending";
  const c = COPY[status];
  return (
    <div className="surface rounded-2xl p-8 text-center shadow-sm">
      <h1 className="font-heading text-2xl font-semibold text-ink">{c.title}</h1>
      <p className="mt-3 text-muted-foreground">{c.body}</p>
      <p className="mt-6 text-xs text-muted-foreground">Reference {TOPUP_REF.test(reference) ? reference : "—"}</p>
    </div>
  );
}

export default function TopupReturnPage({ params }: { params: Params }) {
  return (
    <main id="main" className="min-h-dvh bg-background px-4 py-16">
      <div className="mx-auto max-w-md">
        <p className="mb-6 text-center font-heading text-lg font-semibold text-brand">TapIn</p>
        <Suspense fallback={<Skeleton className="h-48 w-full rounded-2xl" />}>
          <Status params={params} />
        </Suspense>
      </div>
    </main>
  );
}
