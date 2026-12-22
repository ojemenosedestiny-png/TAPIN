import { Suspense } from "react";
import Link from "next/link";
import { ChevronLeft, LogOut } from "lucide-react";
import { Wordmark } from "@/components/brand/logo";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolWordmark } from "@/components/brand/school-logo";
import { PoweredBy } from "@/components/brand/powered-by";
import { Skeleton } from "@/components/ui/skeleton";
import { siteSchool } from "@/lib/brand-server";
import { parentSignOut } from "@/app/parent/login/actions";

/** The school's name and colours on its own address, TapIn's otherwise (a parent may have children at two schools). */
async function Mark() {
  const brand = await siteSchool();
  return brand ? <><BrandStyle brand={brand} /><SchoolWordmark brand={brand} className="pr-3" /></> : <Wordmark className="text-sm" markClassName="size-8" />;
}

/** The frame of the parent portal's inner pages: the school's mark, a way back, and sign out. */
export function PortalFrame({ back = { href: "/parent", label: "My children" }, wide = false, children }: { back?: { href: string; label: string } | null; wide?: boolean; children: React.ReactNode }) {
  const width = wide ? "max-w-3xl" : "max-w-2xl";
  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b border-border bg-card print:hidden">
        <div className={`mx-auto flex ${width} items-center justify-between px-4 py-3`}>
          <Suspense fallback={<span className="h-8" />}><Mark /></Suspense>
          <form action={parentSignOut}>
            <button type="submit" className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground hover:text-ink"><LogOut className="size-4" aria-hidden /> Sign out</button>
          </form>
        </div>
      </header>
      <main id="main" className={`mx-auto ${width} px-4 py-6`}>
        {back && <Link href={back.href} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink print:hidden"><ChevronLeft className="size-4" aria-hidden /> {back.label}</Link>}
        <Suspense fallback={<div className="space-y-4" aria-busy="true"><Skeleton className="h-10 w-56" /><Skeleton className="h-64 w-full rounded-2xl" /></div>}>
          {children}
        </Suspense>
        <div className="mt-10 flex justify-center print:hidden"><PoweredBy /></div>
      </main>
    </div>
  );
}
