import { ThemeToggle } from "@/components/theme/theme";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import { Logo, TAGLINE } from "@/components/brand/logo";
import { cn } from "@/lib/utils";
import type { SchoolBrand } from "@/lib/brand";

/**
 * The frame every sign-in page shares: soft blue background, the school's logo in a raised tile, a big welcome,
 * then the page's own content. The school's colour stays; TapIn blue sits beside it.
 */
export function AuthFrame({ brand, title, subtitle, children, footer, width = "max-w-sm", wrap = true }: {
  brand: SchoolBrand | null; title: string; subtitle?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode;
  width?: string; wrap?: boolean;
}) {
  const inner = (
    <div className={cn("motion-rise relative w-full", width)}>
      <div className="mb-8 flex flex-col items-center text-center">
        <span className="glass flex size-24 items-center justify-center rounded-[1.75rem] sm:size-28 sm:rounded-[2rem]">
          {brand ? <SchoolLogo brand={brand} className="size-16 shadow-none ring-0 sm:size-[4.5rem]" /> : <Logo className="size-14" />}
        </span>
        {brand && <p className="mt-5 text-sm font-medium text-muted-foreground">{brand.name}</p>}
        <h1 className={cn("font-heading text-[30px] font-bold leading-tight tracking-tight text-ink sm:text-[34px]", brand ? "mt-1" : "mt-5")}>{title}</h1>
        {(subtitle ?? (!brand && TAGLINE)) && <p className="mt-1.5 text-sm text-muted-foreground">{subtitle ?? TAGLINE}</p>}
      </div>
      {children}
      {footer}
      <div className="mt-10 flex justify-center"><PoweredBy /></div>
    </div>
  );
  if (!wrap) return inner;
  return (
    <main id="main" className="auth-canvas flex min-h-dvh items-center justify-center px-4 pb-12 pt-20 sm:py-14">
      <BrandStyle brand={brand} />
      <div className="absolute right-4 top-4 z-10"><ThemeToggle /></div>
      {inner}
    </main>
  );
}

/** The frosted card the form sits in. */
export function AuthCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("glass rounded-3xl p-6 sm:p-7", className)}>{children}</div>;
}

export { AuthSubmit, WithIcon } from "./auth-inputs";
