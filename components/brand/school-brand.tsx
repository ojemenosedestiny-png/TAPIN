import { brandCss, type SchoolBrand } from "@/lib/brand";
import { siteSchool } from "@/lib/brand-server";
import { Logo } from "./logo";
import { SchoolLogo } from "./school-logo";

/** Gives everything on the page the school's colours. */
export function BrandStyle({ brand }: { brand: Pick<SchoolBrand, "primary" | "accent"> | null }) {
  const css = brand ? brandCss(brand.primary, brand.accent) : "";
  return css ? <style dangerouslySetInnerHTML={{ __html: css }} /> : null;
}

/** On a school's own address: its colours and mark. On TapIn's: the TapIn mark. Reads the request, so wrap it in Suspense. */
export async function SiteMark() {
  const brand = await siteSchool();
  return <><BrandStyle brand={brand} />{brand ? <SchoolLogo brand={brand} /> : <Logo className="size-14" />}</>;
}
