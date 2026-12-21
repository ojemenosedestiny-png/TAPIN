import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import { Button } from "@/components/ui/button";
import { logout } from "@/app/(auth)/login/actions";
import { switchMembership } from "@/app/(dashboard)/_actions/membership";
import type { SchoolBrand } from "@/lib/brand";
import { SITE_URL } from "@/lib/site";
import type { Membership } from "@/lib/team";

/**
 * Someone who works at two schools switched to the other one elsewhere, then came back to this school's address.
 * Never show one school's records under another school's name: let them choose.
 */
export function WrongSchool({ site, working, here }: { site: SchoolBrand; working: string | null; here: Membership[] }) {
  return (
    <main id="main" className="canvas flex min-h-dvh items-center justify-center px-4 py-12">
      <BrandStyle brand={site} />
      <div className="surface w-full max-w-sm rounded-2xl p-6 text-center">
        <SchoolLogo brand={site} className="mx-auto" />
        <h1 className="mt-4 text-xl font-semibold text-ink">This is {site.name}&apos;s page</h1>
        <p className="mt-2 text-sm text-muted-foreground">You are working in {working ?? "another school"} just now.</p>
        <div className="mt-6 space-y-2">
          {here[0] && (
            <form action={switchMembership}>
              <input type="hidden" name="membership" value={`${here[0].schoolId}:${here[0].role}`} />
              <Button type="submit" className="w-full">Switch to this school</Button>
            </form>
          )}
          <Button asChild variant="outline" className="w-full"><a href={SITE_URL}>Go to {new URL(SITE_URL).hostname}</a></Button>
          <form action={logout}><Button type="submit" variant="ghost" className="w-full">Sign out</Button></form>
        </div>
      </div>
    </main>
  );
}
