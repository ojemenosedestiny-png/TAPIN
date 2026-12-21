import type { Metadata } from "next";
import Link from "next/link";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NOT_ON_PLAN } from "@/lib/feature-guard";
import { getCurrentUser } from "@/lib/auth/session";
import { isAdminRole, homePath } from "@/lib/auth/roles";

export const metadata: Metadata = { title: "Not available" };

/** Where a page for a switched-off feature sends people (requireFeature). It doesn't say which feature. */
export default async function NotAvailablePage() {
  const user = await getCurrentUser();
  return (
    <section className="surface mx-auto mt-10 max-w-lg rounded-2xl px-6 py-10 text-center" aria-labelledby="na-h">
      <Lock className="mx-auto size-8 text-muted-foreground" aria-hidden />
      <h1 id="na-h" className="mt-4 text-xl font-semibold text-ink">{NOT_ON_PLAN}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {isAdminRole(user?.role) ? "Ask TapIn if you'd like it switched on. Anything you saved before is kept." : "Ask your school's admin if you think you should have it."}
      </p>
      <Button asChild className="mt-6"><Link href={user ? homePath(user.role, user.schoolKind) : "/"}>Go to your home page</Link></Button>
    </section>
  );
}
