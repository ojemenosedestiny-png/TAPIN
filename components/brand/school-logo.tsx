import { cn } from "@/lib/utils";
import type { SchoolBrand } from "@/lib/brand";

/** The school's logo on a white tile (logos are drawn for paper), or its first letter in its own colour. */
export function SchoolLogo({ brand, className }: { brand: Pick<SchoolBrand, "name" | "logo">; className?: string }) {
  if (!brand.logo) {
    return <span aria-hidden className={cn("flex size-14 shrink-0 items-center justify-center rounded-2xl bg-brand font-heading text-xl font-bold text-primary-foreground", className)}>{brand.name.trim().charAt(0).toUpperCase()}</span>;
  }
  // eslint-disable-next-line @next/next/no-img-element -- already a small PNG, served by our own route
  return <img src={brand.logo} alt="" className={cn("size-14 shrink-0 rounded-2xl bg-white object-contain p-1 ring-1 ring-border", className)} />;
}

/** Logo and name side by side: the top of the menu. */
export function SchoolWordmark({ brand, className, logoClassName }: { brand: SchoolBrand; className?: string; logoClassName?: string }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-3", className)}>
      <SchoolLogo brand={brand} className={cn("size-10 rounded-xl text-base", logoClassName)} />
      <span className="min-w-0">
        <span className="line-clamp-3 font-heading text-[15px] font-semibold leading-tight text-ink">{brand.name}</span>
        {brand.motto && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{brand.motto}</span>}
      </span>
    </span>
  );
}
