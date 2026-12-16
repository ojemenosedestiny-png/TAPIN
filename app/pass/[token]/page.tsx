import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { passDay } from "@/lib/church-pass-server";
import { QR_PASS_PREFIX, hashQrToken } from "@/lib/pickup";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { AutoRefresh } from "@/components/dashboard/auto-refresh";
import { QrCode } from "@/components/pickup/qr-code";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Your pass", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = Promise<{ token: string }>;

const longDay = (day: string) => new Intl.DateTimeFormat("en-NG", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** What this pass can do now. No family names: anyone holding the phone can see this page. */
async function find(token: string): Promise<{ is: "ready"; church: string; day: string } | { is: "waiting"; church: string } | { is: "over" }> {
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!/^[A-Za-z0-9_-]{30,64}$/.test(token)) return { is: "over" };
  // A whole church can share one Wi-Fi address, and a waiting page asks again every few seconds.
  if (!(await checkRateLimitShared(`pass:${ip}`, { max: 6000, windowMs: 60 * 60_000 })).ok) throw new Error("too many pass requests");
  const db = createAdminClient();
  const { data: person } = await db.from("pickup_people").select("status, qr_until, schools(name, timezone)").eq("qr_token_hash", hashQrToken(token)).not("qr_until", "is", null).maybeSingle();
  if (person) {
    const church = person.schools as unknown as { name: string; timezone: string };
    return person.status === "active" && Date.parse(person.qr_until as string) > Date.now() ? { is: "ready", church: church.name, day: passDay(person.qr_until as string, church.timezone) } : { is: "over" };
  }
  const { data: form } = await db.from("family_signups").select("schools(name)").eq("pass_token", token).maybeSingle();
  return form ? { is: "waiting", church: (form.schools as unknown as { name: string }).name } : { is: "over" };
}

async function Pass({ params }: { params: Params }) {
  await connection();
  const { token } = await params;
  const pass = await find(token);
  if (pass.is === "ready") {
    return (
      <>
        <p className="text-muted-foreground">{pass.church}</p>
        <h1 className="mt-1 font-heading text-[28px] font-semibold leading-tight text-ink">Your family&apos;s pass</h1>
        <div className="mt-6 flex justify-center"><QrCode value={`${QR_PASS_PREFIX}${token}`} size={264} label="Your pass" /></div>
        <p className="mt-6 text-lg font-medium text-ink">For {longDay(pass.day)}</p>
        <p className="mt-2 text-muted-foreground">Show this at the children&apos;s desk to check in, and again to collect your children. Take a screenshot in case your internet goes.</p>
        <p className="mt-2 text-muted-foreground">Keep it to yourself: whoever shows it can ask for your children.</p>
      </>
    );
  }
  if (pass.is === "waiting") {
    return (
      <div role="status">
        <p className="text-muted-foreground">{pass.church}</p>
        <h1 className="mt-1 font-heading text-[28px] font-semibold leading-tight text-ink">Please see the welcome desk</h1>
        <p className="mt-3 text-muted-foreground">They have your details. As soon as they say yes, your pass shows here. Keep this page open.</p>
        <AutoRefresh seconds={8} />
      </div>
    );
  }
  return (
    <>
      <h1 className="font-heading text-[28px] font-semibold leading-tight text-ink">This pass isn&apos;t working</h1>
      <p className="mt-3 text-muted-foreground">A pass is for one service day, and a new one replaces the old one. Please ask at the church&apos;s welcome desk.</p>
    </>
  );
}

/** A first-timer's pass, on their own phone. The link is the key, like a card. */
export default function PassPage({ params }: { params: Params }) {
  return (
    <main id="main" className="min-h-dvh bg-background px-4 py-10">
      <div className="surface mx-auto max-w-md rounded-2xl p-6 text-center sm:p-8">
        <Suspense fallback={<Skeleton className="h-[420px] w-full rounded-xl" />}><Pass params={params} /></Suspense>
      </div>
    </main>
  );
}
