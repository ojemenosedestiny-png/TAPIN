import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { CalendarClock, Check, CircleDot, MapPin } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { brandById } from "@/lib/brand-server";
import { applicationByCode, schoolBase, settleAdmissionPayment, type PayStatus, type PublicApplication } from "@/lib/admissions-server";
import { ADM_PAY_REF, APPLICATION_CODE, TEST_LABEL, testWhen } from "@/lib/admissions";
import { payUrl } from "@/lib/fees";
import { formatKobo } from "@/lib/money";
import { loadFeeRule, paymentFeeKobo } from "@/lib/payment-fee";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { ApplyNote, ApplyShell } from "@/components/admissions/apply-shell";
import { AddDocument, DocumentRow, PayFee } from "./parts";

export const metadata: Metadata = { title: "Your application", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = Promise<{ code: string }>;
type Search = Promise<{ ref?: string }>;

// After the payment page sends the parent back here with ?ref=.
const AFTER: Partial<Record<PayStatus, { title: string; body: string }>> = {
  paid: { title: "Form fee received", body: "Thank you. The school has your application, and a confirmation is on its way to your WhatsApp." },
  pending: { title: "Waiting for the payment", body: "The payment hasn't been confirmed yet. A transfer can take a few minutes. This page updates when it arrives." },
  failed: { title: "Payment didn't go through", body: "No money was taken. You can try again below." },
  cancelled: { title: "Payment cancelled", body: "No money was taken. You can try again below." },
  expired: { title: "That payment link expired", body: "No money was taken. You can start again below." },
};

type Step = { title: string; detail?: string; state: "done" | "now" | "later" };

function steps(a: PublicApplication): Step[] {
  const decided = a.status === "accepted" || a.status === "declined";
  const out: Step[] = [{ title: "Application sent", state: "done" }];
  if (a.feeKobo > 0 || a.waived) {
    out.push(a.paid
      ? { title: a.waived ? "Form fee waived by the school" : "Form fee paid", state: "done" }
      : { title: "Pay the form fee", detail: "The school sees your application once it's paid.", state: "now" });
  }
  out.push({
    title: a.test ? `${TEST_LABEL[a.test.kind][0].toUpperCase()}${TEST_LABEL[a.test.kind].slice(1)}` : "Entrance test or interview",
    // While it's coming up, the box above shows the date; afterwards the timeline keeps it.
    detail: a.test ? (decided ? testWhen(a.test.at, a.timezone) : undefined) : a.paid && !decided ? "The school will send you a date on WhatsApp." : undefined,
    state: decided ? "done" : a.test ? "now" : "later",
  });
  out.push({
    title: a.status === "accepted" ? "Offered a place" : a.status === "declined" ? "Decision made" : "Decision",
    state: decided ? "done" : "later",
  });
  return out;
}

function Timeline({ items }: { items: Step[] }) {
  return (
    <ol className="relative space-y-5">
      {items.map((s, i) => (
        <li key={i} className="relative flex gap-3">
          {i < items.length - 1 && <span aria-hidden className={cn("absolute left-[13px] top-7 h-[calc(100%-0.25rem)] w-px", s.state === "done" ? "bg-brand/40" : "bg-border")} />}
          <span aria-hidden className={cn(
            "relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full",
            s.state === "done" ? "bg-brand text-white" : s.state === "now" ? "bg-brand/15 text-brand ring-1 ring-brand" : "bg-muted text-muted-foreground",
          )}>
            {s.state === "done" ? <Check className="size-3.5" /> : <CircleDot className="size-3.5" />}
          </span>
          <div className="min-w-0 pt-0.5">
            <p className={cn("text-sm", s.state === "later" ? "text-muted-foreground" : "font-medium text-ink")}>
              {s.title}<span className="sr-only">{s.state === "done" ? " (done)" : s.state === "now" ? " (now)" : ""}</span>
            </p>
            {s.detail && <p className="mt-0.5 text-sm text-muted-foreground">{s.detail}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

const card = "surface rounded-2xl p-5 sm:p-7";

async function Status({ params, searchParams }: { params: Params; searchParams: Search }) {
  await connection();
  const [{ code }, { ref }] = await Promise.all([params, searchParams]);
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!(await checkRateLimitShared(`apply-page:${ip}`, { max: 60, windowMs: 10 * 60_000 })).ok) {
    return <ApplyShell brand={null}><ApplyNote title="Too many tries">Please wait a few minutes and open the link again.</ApplyNote></ApplyShell>;
  }
  const db = createAdminClient();
  let after: { title: string; body: string } | null = null;
  if (ref && ADM_PAY_REF.test(ref)) {
    const r = await settleAdmissionPayment(db, ref);
    if (r.code === code) after = AFTER[r.status] ?? null;
  }
  const a = APPLICATION_CODE.test(code) ? await applicationByCode(db, code) : null;
  if (!a) {
    return <ApplyShell brand={null}><ApplyNote title="Application not found">Check you opened the whole link from the school&apos;s message, or ask the school office.</ApplyNote></ApplyShell>;
  }
  const brand = await brandById(a.schoolId);
  const open = a.status === "unpaid" || a.status === "new" || a.status === "test";
  const uploaded = new Set(a.documents.map((d) => d.label));
  const missing = a.asked.filter((d) => !uploaded.has(d));
  const fee = formatKobo(a.feeKobo);
  const payFee = a.status === "unpaid" ? paymentFeeKobo(a.feeKobo, await loadFeeRule(db)) : 0;

  return (
    <ApplyShell brand={brand}>
      <div className="space-y-4">
        {after && (
          <div role="status" className="rounded-2xl border border-border bg-card p-5">
            <p className="font-medium text-ink">{after.title}</p>
            <p className="mt-1 text-sm text-muted-foreground">{after.body}</p>
          </div>
        )}

        <section className={card}>
          <p className="text-sm text-muted-foreground">Application for {a.className}</p>
          <h1 className="mt-1 break-words font-heading text-2xl font-semibold text-ink">{a.child}</h1>

          {a.status === "accepted" && (
            <div className="mt-5 rounded-xl bg-brand/10 p-4">
              <p className="font-medium text-ink">Congratulations. {a.child.split(" ")[0]} has been offered a place in {a.className}.</p>
              {a.admissionNo && <p className="mt-2 text-sm text-ink">Admission number: <span className="font-semibold tabular-nums">{a.admissionNo}</span></p>}
              {a.decisionNote && <p className="mt-2 text-sm text-muted-foreground">{a.decisionNote}</p>}
              <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                {a.billCode && <a href={payUrl(a.billCode)} className="inline-flex h-11 items-center justify-center rounded-lg bg-brand px-4 text-sm font-medium text-white hover:bg-brand-dark md:h-10">See and pay the first bill</a>}
                <a href={`${schoolBase(a.slug)}/parent/login`} className="inline-flex h-11 items-center justify-center rounded-lg border border-border bg-card px-4 text-sm font-medium text-ink hover:bg-muted md:h-10">Parent sign-in</a>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">Sign in to the parent page with the WhatsApp number you applied with.</p>
            </div>
          )}
          {a.status === "declined" && (
            <div className="mt-5 rounded-xl bg-muted/60 p-4 text-sm">
              <p className="text-ink">Thank you for applying to {a.school}. We&apos;re sorry we can&apos;t offer {a.child.split(" ")[0]} a place this time.</p>
              {a.decisionNote && <p className="mt-2 text-muted-foreground">{a.decisionNote}</p>}
            </div>
          )}

          {a.test && open && (
            <div className="mt-5 space-y-2 rounded-xl border border-border p-4 text-sm">
              <p className="flex items-start gap-2 font-medium text-ink"><CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
                {TEST_LABEL[a.test.kind][0].toUpperCase() + TEST_LABEL[a.test.kind].slice(1)}: {testWhen(a.test.at, a.timezone)}</p>
              {a.test.place && <p className="flex items-start gap-2 text-ink"><MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />{a.test.place}</p>}
              {a.test.note && <p className="text-muted-foreground">{a.test.note}</p>}
            </div>
          )}

          <div className="mt-6"><Timeline items={steps(a)} /></div>

          {a.status === "unpaid" && (
            <div className="mt-6 border-t border-border pt-6">
              <p className="mb-3 text-sm text-ink">Form fee: <span className="font-semibold">{fee}</span>{payFee > 0 && <> + {formatKobo(payFee)} payment fee</>}</p>
              <PayFee code={a.code} feeText={formatKobo(a.feeKobo + payFee)} />
              <p className="mt-3 text-xs text-muted-foreground">An application whose form fee isn&apos;t paid within 7 days is removed.</p>
            </div>
          )}
        </section>

        {(open || a.documents.length > 0) && (
          <section className={card} aria-labelledby="docs">
            <h2 id="docs" className="font-heading text-lg font-semibold text-ink">Documents</h2>
            {a.documentsRemoved ? (
              <p className="mt-2 text-sm text-muted-foreground">The documents for this application have been deleted.</p>
            ) : (
              <>
                {open && a.asked.length > 0 && (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {missing.length ? <>The school asks for: {a.asked.join(", ")}.</> : <>Thank you. Everything the school asked for is here.</>}
                  </p>
                )}
                {a.documents.length > 0 && (
                  <ul className="mt-3 divide-y divide-border border-y border-border">
                    {a.documents.map((d) => <DocumentRow key={d.id} code={a.code} id={d.id} label={d.label} name={d.name} canRemove={open} />)}
                  </ul>
                )}
                {open && a.documents.length < 8 && <div className="mt-5"><AddDocument code={a.code} asked={a.asked} missing={missing} /></div>}
              </>
            )}
          </section>
        )}

        <p className="px-2 text-center text-xs text-muted-foreground">Keep this link private: it&apos;s how you follow your application.</p>
      </div>
    </ApplyShell>
  );
}

export default function ApplicationStatusPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<div className="mx-auto max-w-lg px-4 py-16"><Skeleton className="h-96 w-full rounded-2xl" /></div>}>
      <Status params={params} searchParams={searchParams} />
    </Suspense>
  );
}
