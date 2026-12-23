import { ThemeToggle } from "@/components/theme/theme";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import type { SchoolBrand } from "@/lib/brand";

/** The frame of the public admissions pages: the school's colours, logo and name. */
export function ApplyShell({ brand, children, wide = false }: { brand: SchoolBrand | null; children: React.ReactNode; wide?: boolean }) {
  return (
    <main id="main" className="canvas relative min-h-dvh px-4 pb-12 pt-16 sm:pt-14">
      <BrandStyle brand={brand} />
      <div className="absolute right-4 top-4"><ThemeToggle /></div>
      <div className={wide ? "mx-auto w-full max-w-2xl" : "mx-auto w-full max-w-lg"}>
        {brand && (
          <div className="mb-8 flex items-center gap-3">
            <SchoolLogo brand={brand} className="size-12 shrink-0" />
            <div className="min-w-0">
              <p className="font-heading text-lg font-semibold leading-tight text-ink">{brand.name}</p>
              {brand.motto && <p className="mt-0.5 truncate text-sm text-muted-foreground">{brand.motto}</p>}
            </div>
          </div>
        )}
        {children}
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}

export function ApplyNote({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="surface rounded-2xl p-6 sm:p-8">
      <h1 className="font-heading text-2xl font-semibold text-ink">{title}</h1>
      <div className="mt-2 text-muted-foreground">{children}</div>
    </div>
  );
}
