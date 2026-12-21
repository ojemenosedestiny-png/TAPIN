import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { ForgotForm } from "./forgot-form";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import type { SchoolBrand } from "@/lib/brand";


/** TapIn's own page, or a school's on its own address. */
export function ForgotView({ brand = null }: { brand?: SchoolBrand | null }) {
  return (
    <main id="main" className="flex min-h-dvh items-center justify-center canvas px-4 py-12">
      <BrandStyle brand={brand} />
      <div className="motion-rise w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          {brand ? <SchoolLogo brand={brand} /> : <Logo className="size-14" />}
          <h1 className="mt-4 text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">Reset your password</h1>
          <p className="mt-1 text-sm text-muted-foreground">We&apos;ll email you a link to choose a new one.</p>
        </div>
        <div className="surface rounded-xl p-6 shadow-sm">
          <ForgotForm />
        </div>
        <p className="mt-6 text-center text-sm"><Link href="/login" className="font-medium text-brand hover:underline">Back to sign in</Link></p>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}
