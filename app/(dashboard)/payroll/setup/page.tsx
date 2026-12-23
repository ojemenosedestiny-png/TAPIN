import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Trash2 } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKobo } from "@/lib/money";
import { components, payAccess } from "@/lib/payroll-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { ComponentDialog, SettingsForm } from "../forms";
import { removeComponentAction } from "../actions";
import { NoPayAccess } from "../no-access";

export const metadata: Metadata = { title: "Payroll settings" };

export default async function PayrollSetupPage() {
  const user = await requireSchoolArea("payroll");
  await requireFeature(user.schoolId, "payroll");
  const db = createAdminClient();
  const access = await payAccess(db, user);
  if (!access.sees) return <NoPayAccess />;
  const comps = await components(db, user.schoolId);
  const kinds = [["allowance", "Allowances"], ["deduction", "Deductions"]] as const;

  return (
    <>
      <Link href="/payroll" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Payroll</Link>
      <PageHeader title="Payroll settings" description="The school's allowances and deductions, pension and expense rules." />
      <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <section className="surface rounded-xl p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <h2 className="font-heading text-lg font-semibold text-ink">Allowances and deductions</h2>
              <p className="text-sm text-muted-foreground">Tax (PAYE) goes here as a deduction; TapIn doesn&apos;t work it out.</p>
            </div>
            <ComponentDialog />
          </div>
          {comps.length === 0 ? (
            <p className="rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">None yet. Pay can be basic only, or add Housing, Transport, Tax, Loan…</p>
          ) : (
            kinds.map(([k, label]) => {
              const rows = comps.filter((c) => c.kind === k);
              if (!rows.length) return null;
              return (
                <div key={k} className="mb-4 last:mb-0">
                  <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</h3>
                  <ul className="divide-y divide-border rounded-lg border border-border">
                    {rows.map((c) => (
                      <li key={c.id} className="flex items-center gap-2 px-3 py-2">
                        <span className="min-w-0 flex-1 font-medium text-ink">{c.name}</span>
                        <span className="text-sm tabular-nums text-muted-foreground">{c.calc === "percent" ? `${c.default_bps / 100}% of basic` : c.default_kobo ? formatKobo(c.default_kobo) : "Set per person"}</span>
                        <ComponentDialog existing={c} />
                        <ConfirmAction action={removeComponentAction} fields={{ id: c.id }} title={`Remove ${c.name}?`}
                          description="It stops being used from the next payroll. Payrolls already made keep it." confirmLabel="Remove"
                          trigger={<Button variant="ghost" size="sm" aria-label={`Remove ${c.name}`}><Trash2 className="size-4" /></Button>} />
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })
          )}
        </section>
        <section className="surface rounded-xl p-5">
          <h2 className="mb-4 font-heading text-lg font-semibold text-ink">Rules</h2>
          <SettingsForm s={access.settings} director={access.director} />
        </section>
      </div>
    </>
  );
}
