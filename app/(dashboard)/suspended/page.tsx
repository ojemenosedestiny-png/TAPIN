import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PauseCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth/session";
import { canAccessAs, homePath, isAdminRole } from "@/lib/auth/roles";

export const metadata: Metadata = { title: "Account paused" };

/** Where every closed page sends people while TapIn has suspended their school (requireArea). */
export default async function SuspendedPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.suspended) redirect(homePath(user.role, user.schoolKind));
  const place = user.schoolKind === "church" ? "church" : user.schoolKind === "organisation" ? "organisation" : "school";
  const may = (area: Parameters<typeof canAccessAs>[1]) => canAccessAs(user.role, area, user.schoolKind);
  return (
    <section className="surface mx-auto mt-10 max-w-lg rounded-2xl px-6 py-10 text-center" aria-labelledby="sus-h">
      <PauseCircle className="mx-auto size-8 text-muted-foreground" aria-hidden />
      <h1 id="sus-h" className="mt-4 text-xl font-semibold text-ink">Your {place}&apos;s TapIn account is paused</h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {isAdminRole(user.role) ? "Please contact TapIn to switch it back on. Nothing has been deleted." : `Please speak to your ${place}'s management. Nothing has been deleted.`}
      </p>
      <p className="mt-3 text-sm leading-6 text-ink">
        Safety carries on: {place === "organisation" ? "taps at the door and the emergency roll call still work." : place === "church" ? "check-in, collecting children and the emergency roll call still work." : "gate taps, safe pickup and the emergency roll call still work."}
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {may("emergency") && <Button asChild><Link href="/emergency">Emergency roll call</Link></Button>}
        {may("pickup") && <Button asChild variant="outline"><Link href="/pickup">Safe pickup</Link></Button>}
        {may("invoices") && <Button asChild variant="outline"><Link href="/invoices">Invoices</Link></Button>}
      </div>
    </section>
  );
}
