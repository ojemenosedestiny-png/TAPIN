import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { brandById } from "@/lib/brand-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { teachRights } from "@/lib/teach-server";
import { cardViews, classResults, pickTerm, resultTerms, todayIn } from "@/lib/results-server";
import { ReportCard } from "@/components/results/report-card";
import { PrintButton } from "@/app/(dashboard)/reports/print-button";

export const metadata: Metadata = { title: "Report cards" };

export default async function PrintCardsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ term?: string; student?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const user = await requireSchoolArea("results");
  await requireFeature(user.schoolId, "results");
  const db = createAdminClient();
  const [rights, terms, { data: school }, brand] = await Promise.all([
    teachRights(db, user), resultTerms(db, user.schoolId), db.from("schools").select("timezone, address").eq("id", user.schoolId).single(), brandById(user.schoolId),
  ]);
  if (!isAdminRole(user.role) && !rights.ownClasses.has(id)) notFound();
  const today = todayIn(school?.timezone ?? "Africa/Lagos");
  const term = pickTerm(terms, today, sp.term);
  if (!term) notFound();
  const r = await classResults(db, user.schoolId, term, id, today);
  if (!r) notFound();
  const views = cardViews(r, sp.student && /^[0-9a-f-]{36}$/i.test(sp.student) ? sp.student : undefined);
  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={`/results/class/${id}?term=${term.id}&tab=cards`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> {r.className} results</Link>
        <div className="flex items-center gap-3">
          <p className="text-sm text-muted-foreground">{views.length} card{views.length === 1 ? "" : "s"} · one per page</p>
          <PrintButton />
        </div>
      </div>
      {views.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No cards to print yet.</p> : (
        <div className="space-y-6 print:space-y-0">
          {views.map((v, i) => (
            <ReportCard key={v.studentId} v={v} brand={brand} address={(school?.address as string) ?? null} className={i < views.length - 1 ? "print:break-after-page" : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}
