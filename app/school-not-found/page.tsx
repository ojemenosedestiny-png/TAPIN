import type { Metadata } from "next";
import { Logo } from "@/components/brand/logo";
import { PoweredBy } from "@/components/brand/powered-by";
import { Button } from "@/components/ui/button";
import { SITE_URL } from "@/lib/site";

export const metadata: Metadata = { title: "School not found" };

/** proxy.ts shows this (as a 404) for an address no school uses, e.g. emerlad.tapinsafe.app. */
export default function SchoolNotFound() {
  return (
    <main id="main" className="canvas flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="motion-rise w-full max-w-sm text-center">
        <Logo className="mx-auto size-14" />
        <h1 className="mt-4 text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">School not found</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">No school uses this web address. Check the spelling, or ask your school for its link.</p>
        <Button asChild className="mt-6"><a href={SITE_URL}>Go to TapIn</a></Button>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}
