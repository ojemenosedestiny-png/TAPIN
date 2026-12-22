import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { weeksInTerm, type Term } from "@/lib/scheme";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { TermForm } from "../forms";
import { deleteTerm } from "../actions";

export const metadata: Metadata = { title: "Terms" };

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export default async function TermsPage() {
  const user = await requireSchoolArea("scheme");
  await requireFeature(user.schoolId, "scheme_of_work");
  if (!isAdminRole(user.role)) redirect("/scheme");
  const { data } = await createAdminClient().from("academic_terms").select("id, name, starts_on, ends_on, break_starts, break_ends")
    .eq("school_id", user.schoolId).order("starts_on", { ascending: false });
  const terms = (data ?? []) as (Term & { id: string; name: string })[];

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2 -ml-2"><Link href="/scheme"><ArrowLeft className="size-4" aria-hidden /> Scheme of work</Link></Button>
      <PageHeader title="Terms" description="Week 1 is the week a term starts. A full week of mid-term break isn't counted, so the weeks match the scheme." />
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <section className="surface rounded-xl">
          {terms.length === 0 ? <p className="p-6 text-sm text-muted-foreground">No terms yet. Add this term on the right.</p> : (
            <ul className="divide-y divide-border">
              {terms.map((t) => (
                <li key={t.id} className="space-y-3 px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-medium text-ink">{t.name}</p>
                      <p className="text-sm text-muted-foreground">
                        {day(t.starts_on)} to {day(t.ends_on)} · {weeksInTerm(t)} weeks
                        {t.break_starts && t.break_ends ? ` · break ${day(t.break_starts)} to ${day(t.break_ends)}` : ""}
                      </p>
                    </div>
                    <ConfirmDelete action={deleteTerm} id={t.id} label="Delete" title={`Delete ${t.name}?`}
                      body="A term with schemes of work can't be deleted until its schemes are." />
                  </div>
                  <details>
                    <summary className="cursor-pointer text-sm font-medium text-brand">Change dates</summary>
                    <div className="mt-3"><TermForm term={t} /></div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside className="surface h-fit rounded-xl p-5">
          <h2 className="mb-4 font-semibold text-ink">Add a term</h2>
          <TermForm />
        </aside>
      </div>
    </>
  );
}
