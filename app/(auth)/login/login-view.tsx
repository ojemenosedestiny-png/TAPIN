import { Suspense } from "react";
import Link from "next/link";
import { Logo, TAGLINE, TapInWord } from "@/components/brand/logo";
import { Ripple } from "@/components/brand/ripple";
import { Skeleton } from "@/components/ui/skeleton";
import { ThemeToggle } from "@/components/theme/theme";
import { LoginForm } from "./login-form";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import { brandColours, panelColour, type SchoolBrand } from "@/lib/brand";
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
  const tint = brand ? brandColours(brand.primary, brand.accent).dark : {};
  const glow = tint["--brand"];
  return (
    <main id="main" className="grid min-h-dvh bg-background lg:grid-cols-[1.05fr_1fr]">
      <BrandStyle brand={brand} />
      {/* Brand panel */}
      <section aria-hidden className="relative hidden overflow-hidden bg-[#06302c] p-12 text-white lg:flex lg:flex-col lg:justify-between" style={glow ? { background: panelColour(brand!.primary) } : undefined}>
        <div className="absolute inset-0 bg-[radial-gradient(800px_500px_at_100%_0%,rgb(45_212_191/0.28),transparent_60%),radial-gradient(600px_400px_at_0%_100%,rgb(245_158_11/0.14),transparent_60%)]"
          style={glow ? { backgroundImage: `radial-gradient(800px 500px at 100% 0%, ${glow}47, transparent 60%), radial-gradient(600px 400px at 0% 100%, ${tint["--ring"] ?? "#f59e0b"}24, transparent 60%)` } : undefined} />
        {/* NFC waves */}
        <div className="absolute -right-28 top-1/2 size-[600px] -translate-y-1/2 text-teal-200/60" style={glow ? { color: `${glow}99` } : undefined}>
          <Ripple rings={4} durationMs={4800} still={4} />
          <span className="kiosk-breathe absolute left-1/2 top-1/2 size-40 -translate-x-1/2 -translate-y-1/2 rounded-full bg-teal-300/20 blur-3xl" style={glow ? { background: `${glow}33` } : undefined} />
          <span className="absolute left-1/2 top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-teal-200 shadow-[0_0_24px_6px_rgb(94_234_212/0.5)]" style={glow ? { background: glow, boxShadow: `0 0 24px 6px ${glow}80` } : undefined} />
        </div>
        <div className="relative flex items-center gap-3">
          {brand
            ? <><SchoolLogo brand={brand} className="ring-0" /><span className="max-w-sm font-heading text-xl font-semibold leading-tight">{brand.name}</span></>
            : <><Logo className="size-11" variant="inverse" title="" animated /><TapInWord onDark className="text-2xl" /></>}
        </div>
        <div className="relative max-w-md">
          <p className="font-heading text-4xl font-semibold leading-[1.1] tracking-tight">Every child.<br />Accounted for.</p>
          <ul className="mt-10 space-y-6">
            {POINTS.map(([title, body], i) => (
              <li key={title} className="motion-rise flex gap-4" style={{ "--d": `${200 + i * 90}ms` } as React.CSSProperties}>
                <span className="mt-1.5 size-2 shrink-0 rounded-full bg-teal-300 shadow-[0_0_0_4px_rgb(94_234_212/0.15)]" style={glow ? { background: glow, boxShadow: `0 0 0 4px ${glow}26` } : undefined} />
                <span><span className="block font-medium">{title}</span><span className="mt-0.5 block text-sm leading-6 text-white/65">{body}</span></span>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-white/45">{brand?.motto ?? "NFC attendance for schools in Nigeria"}</p>
      </section>

      {/* Form */}
      <section className="canvas relative flex items-center justify-center px-4 py-12">
        <div className="absolute right-4 top-4"><ThemeToggle /></div>
        <div className="motion-rise w-full max-w-sm">
          <div className="mb-8 flex flex-col items-center text-center lg:items-start lg:text-left">
            {brand ? <SchoolLogo brand={brand} className="size-16 lg:hidden" /> : <Logo className="size-14 lg:hidden" />}
            <h1 className="mt-4 text-3xl font-semibold text-ink lg:mt-0">{group ? GROUP_TEXT[group].heading : brand ? "Sign in" : "Sign in to TapIn"}</h1>
            <p className="mt-1.5 text-sm text-muted-foreground">{brand ? brand.name : TAGLINE}</p>
          </div>
          <div className="surface rounded-2xl p-6 sm:p-7">
            <Suspense fallback={<FormSkeleton />}>
              <LoginFormWithNotice searchParams={searchParams} group={group} />
            </Suspense>
          </div>
          <p className="mt-6 text-center text-sm lg:text-left"><Link href="/forgot" className="font-medium text-brand hover:underline">Forgot password?</Link></p>
          {group
            ? <p className="mt-2 text-center text-sm lg:text-left"><Link href="/?choose=1" className="font-medium text-brand hover:underline">Not {GROUP_TEXT[group].who}? Choose your sign-in</Link></p>
            : brand?.kind === "school" && <p className="mt-2 text-center text-sm lg:text-left"><Link href="/parent/login" className="font-medium text-brand hover:underline">Parents, sign in here</Link></p>}
          <p className="mt-2 text-center text-xs text-muted-foreground lg:text-left">Accounts are created by your school admin{brand?.phone ? ` (${formatNgPhone(brand.phone)})` : ""}. <Link href="/privacy" className="hover:underline">Privacy</Link></p>
          <div className="mt-10 flex justify-center"><PoweredBy /></div>
        </div>
      </section>
    </main>
  );
}
