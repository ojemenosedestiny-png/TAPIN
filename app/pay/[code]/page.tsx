import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { billByCode, settleFeePayment, type FeePaymentStatus } from "@/lib/fees-server";
import { BILL_CODE, FEE_MIN_PAYMENT_KOBO, FEE_PAY_REF, dueDateText } from "@/lib/fees";
import { formatKobo } from "@/lib/money";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { Skeleton } from "@/components/ui/skeleton";
import { loadFeeRule } from "@/lib/payment-fee";
import { PayForm } from "./pay-form";

export const metadata: Metadata = { title: "Pay school fees", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = Promise<{ code: string }>;
type Search = Promise<{ ref?: string }>;

// After the payment page sends the parent back here with ?ref=.
const AFTER: Record<Exclude<FeePaymentStatus, "unknown">, { title: string; body: string }> = {
  paid: { title: "Payment received", body: "Thank you. The school has it, and your receipt is on WhatsApp." },
  pending: { title: "Waiting for the payment", body: "The payment hasn't been confirmed yet. A transfer can take a few minutes; your WhatsApp receipt comes as soon as it arrives. You can close this page." },
  failed: { title: "Payment didn't go through", body: "No money was taken. You can try again below." },
  cancelled: { title: "Payment cancelled", body: "No money was taken. You can try again below." },
  expired: { title: "That payment link expired", body: "No money was taken. You can start again below." },
};

function Card({ children }: { children: React.ReactNode }) {
  return <div className="surface rounded-2xl p-6 shadow-sm sm:p-8">{children}</div>;
}

async function Bill({ params, searchParams }: { params: Params; searchParams: Search }) {
  await connection();
  const [{ code }, { ref }] = await Promise.all([params, searchParams]);
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const allowed = (await checkRateLimitShared(`pay-page:${ip}`, { max: 30, windowMs: 10 * 60_000 })).ok;
  if (!allowed) return <Card><h1 className="font-heading text-xl font-semibold text-ink">Too many tries</h1><p className="mt-2 text-muted-foreground">Please wait a few minutes and open the link again.</p></Card>;

  const db = createAdminClient();
  let after: (typeof AFTER)[keyof typeof AFTER] | null = null;
  if (ref && FEE_PAY_REF.test(ref)) {
    const r = await settleFeePayment(db, ref);
    if (r.status !== "unknown" && r.code === code) after = AFTER[r.status];
  }
  const bill = BILL_CODE.test(code) ? await billByCode(db, code) : null;
  if (!bill) {
    return <Card><h1 className="font-heading text-xl font-semibold text-ink">Bill not found</h1><p className="mt-2 text-muted-foreground">Check you opened the whole link from the school&apos;s message, or ask the school office.</p></Card>;
  }
  const min = Math.min(FEE_MIN_PAYMENT_KOBO, bill.owingKobo);

  return (
    <div className="space-y-4">
      {after && (
        <div role="status" className="rounded-2xl border border-border bg-card p-5">
          <p className="font-medium text-ink">{after.title}</p>
          <p className="mt-1 text-sm text-muted-foreground">{after.body}</p>
        </div>
      )}
      <Card>
        <p className="text-sm text-muted-foreground">{bill.school}</p>
        <h1 className="mt-1 font-heading text-2xl font-semibold text-ink">{bill.first} {bill.last.slice(0, 1)}. · {bill.term} fees</h1>
        <p className="mt-1 text-sm text-muted-foreground">Due by {dueDateText(bill.dueOn)}</p>

        <table className="mt-6 w-full text-sm">
          <tbody>
            {bill.lines.map((l, i) => (
              <tr key={i} className="border-b border-border/60">
                <td className="py-2 text-ink">{l.label}</td>
                <td className="py-2 text-right tabular-nums text-ink">{formatKobo(l.amountKobo)}</td>
              </tr>
            ))}
            <tr><td className="pt-3 text-muted-foreground">Total</td><td className="pt-3 text-right tabular-nums text-ink">{formatKobo(bill.totalKobo)}</td></tr>
            {bill.paidKobo > 0 && <tr><td className="pt-1 text-muted-foreground">Paid so far</td><td className="pt-1 text-right tabular-nums text-ink">−{formatKobo(bill.paidKobo)}</td></tr>}
            <tr><td className="pt-2 font-medium text-ink">Still owing</td><td className="pt-2 text-right text-lg font-semibold tabular-nums text-ink">{formatKobo(bill.owingKobo)}</td></tr>
          </tbody>
        </table>

        <div className="mt-6">
          {bill.status === "cancelled" ? (
            <p className="text-muted-foreground">This bill was cancelled. Please contact the school office.</p>
          ) : bill.owingKobo <= 0 ? (
            <p className="font-medium text-ink">Fully paid. Thank you.</p>
          ) : (
            <PayForm code={bill.code} owingNaira={String(bill.owingKobo / 100)} minText={`The smallest payment is ${formatKobo(min)}.`} fee={await loadFeeRule(db)} />
          )}
        </div>
      </Card>
    </div>
  );
}

export default function PayPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <main id="main" className="min-h-dvh bg-background px-4 py-12">
      <div className="mx-auto max-w-md">
        <p className="mb-6 text-center font-heading text-lg font-semibold text-brand">TapIn</p>
        <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
          <Bill params={params} searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
