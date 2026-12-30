import { Suspense } from "react";
import Link from "next/link";
import { Logo, TAGLINE, TapInWord } from "@/components/brand/logo";
import { Skeleton } from "@/components/ui/skeleton";
import { ThemeToggle } from "@/components/theme/theme";
import { LoginForm } from "./login-form";
import { AuthCard, AuthFrame } from "@/components/auth/auth-ui";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import { panelColour, type SchoolBrand } from "@/lib/brand";
import { TapScene } from "@/components/site/figma-art";
import { formatNgPhone } from "@/lib/phone";
import { GROUP_TEXT, type SignInGroup } from "@/lib/auth/sign-in-pages";


const NOTICES: Record<string, string> = {
  idle: "You were signed out after 30 minutes of inactivity.",
  link: "That link has expired or was already used. Ask for a new one below.",
};

export type SearchParams = Promise<{ reason?: string }>;

async function LoginFormWithNotice({ searchParams, group }: { searchParams: SearchParams; group?: SignInGroup }) {
  const { reason } = await searchParams;
  return <LoginForm notice={reason ? NOTICES[reason] : undefined} group={group} />;
}

function FormSkeleton() {
  return (
    <div className="space-y-5" aria-hidden>
      <div className="space-y-2"><Skeleton className="h-4 w-12" /><Skeleton className="h-9 w-full" /></div>
      <div className="space-y-2"><Skeleton className="h-4 w-16" /><Skeleton className="h-9 w-full" /></div>
      <Skeleton className="h-11 w-full" />
    </div>
  );
}

const POINTS = [
  ["Every arrival, on the record", "A tap at the gate signs a child in, with their photo for the guard to check."],
  ["Parents know straight away", "A WhatsApp message the moment their child arrives, leaves or is absent."],
  ["Answers for the head teacher", "Who is in school right now, who is often late, and reports in one click."],
] as const;

/** The sign-in page: TapIn's own, or a school's on its own address. */
export function LoginView({ searchParams, brand = null, group }: { searchParams: SearchParams; brand?: SchoolBrand | null; group?: SignInGroup }) {
  return (
    <main id="main" className="grid min-h-dvh bg-background lg:grid-cols-[1.05fr_1fr]">
      <BrandStyle brand={brand} />
      {/* Brand panel: the TapIn website design, with the reader scene tapping away */}
      <section aria-hidden className="relative hidden overflow-hidden p-10 text-white lg:flex lg:flex-col lg:justify-between xl:p-12"
        style={{ background: `linear-gradient(124.6deg, #102843 10%, ${brand ? panelColour(brand.primary) : "#1e6b70"} 95%)` }}>
        <span className="pointer-events-none absolute -right-40 -top-40 size-[520px] rounded-full border border-white/5" />
        <span className="pointer-events-none absolute -bottom-52 -left-32 size-[480px] rounded-full border-[40px] border-white/[0.03]" />
        <div className="relative flex items-center gap-3">
          {brand
            ? <><SchoolLogo brand={brand} className="ring-0" /><span className="max-w-sm font-heading text-xl font-semibold leading-tight">{brand.name}</span></>
            : <><Logo className="size-11" variant="inverse" title="" animated /><TapInWord onDark className="text-2xl" /></>}
        </div>
        <div className="relative grid items-center gap-8 min-[1700px]:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] min-[1700px]:gap-12">
        <div className="relative w-full max-w-[460px] min-[1700px]:order-2 min-[1700px]:max-w-none">
          <TapScene label={brand ? undefined : "FIG. 01  /  TAPIN GATE READER"} from={brand?.name ?? "TapIn"} className="shadow-[0_40px_80px_-30px_rgb(0_0_0/0.6)] ring-1 ring-white/10" />
        </div>
        <div className="relative max-w-md">
          <p className="text-[40px] font-bold leading-[1.08] tracking-[-0.05em]">Every child.<br /><span className="text-[#8fe3c4]">Accounted for.</span></p>
          <ul className="mt-6 space-y-4">
            {POINTS.map(([title, body], i) => (
              <li key={title} className="motion-rise flex gap-3" style={{ "--d": `${200 + i * 90}ms` } as React.CSSProperties}>
                <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-[#b5e9da]/15 text-[11px] font-bold text-[#b5e9da]">✓</span>
                <span><span className="block font-medium">{title}</span><span className="mt-0.5 block text-sm leading-6 text-white/65 [@media(max-height:960px)]:hidden">{body}</span></span>
              </li>
            ))}
          </ul>
        </div>
        </div>
        <p className="relative mt-6 text-xs text-white/50">{brand?.motto ?? "Smart card attendance for schools in Nigeria"}</p>
      </section>

      {/* Form */}
      <section className="auth-canvas flex items-center justify-center px-4 pb-12 pt-20 sm:py-14">
        <div className="absolute right-4 top-4 z-10"><ThemeToggle /></div>
        <AuthFrame wrap={false} brand={brand} title={group ? GROUP_TEXT[group].heading : "Welcome back"} subtitle={group ? "Sign in to continue." : brand ? "Sign in to continue." : TAGLINE} footer={
          <div className="mt-6 space-y-2 text-center text-sm">
            <p><Link href="/forgot" className="font-medium text-royal hover:underline">Forgot password?</Link></p>
            {group
              ? <p><Link href="/signin?choose=1" className="font-medium text-royal hover:underline">Not {GROUP_TEXT[group].who}? Choose your sign-in</Link></p>
              : brand?.kind === "school" && <p><Link href="/parent/login" className="font-medium text-royal hover:underline">Parents, sign in here</Link></p>}
            <p className="text-xs text-muted-foreground">Accounts are created by your school admin{brand?.phone ? ` (${formatNgPhone(brand.phone)})` : ""}. <Link href="/privacy" className="hover:underline">Privacy</Link></p>
          </div>
        }>
          <AuthCard>
            <Suspense fallback={<FormSkeleton />}>
              <LoginFormWithNotice searchParams={searchParams} group={group} />
            </Suspense>
          </AuthCard>
        </AuthFrame>
      </section>
    </main>
  );
}
