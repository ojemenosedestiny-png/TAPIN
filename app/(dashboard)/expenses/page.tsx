import type { Metadata } from "next";
import Link from "next/link";
import { Download, Paperclip, ReceiptText } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKobo } from "@/lib/money";
import { EXPENSE_STATUS_LABEL, EXPENSE_TONE, canDecideExpense, categoryTotals, monthEnd, monthLabel, monthStart } from "@/lib/payroll";
import { expenses, payAccess, todayIn, type ExpenseRow } from "@/lib/payroll-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { cn } from "@/lib/utils";
import { DecideExpense, NewExpense, PayExpense } from "./forms";
import { withdrawExpenseAction } from "./actions";

export const metadata: Metadata = { title: "Expenses" };

const day = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const sp = await searchParams;
  const user = await requireSchoolArea("expenses");
  await requireFeature(user.schoolId, "expenses");
  const db = createAdminClient();
  const [access, { data: school }] = await Promise.all([payAccess(db, user), db.from("schools").select("timezone").eq("id", user.schoolId).single()]);
  const today = todayIn(school?.timezone ?? "Africa/Lagos");
  const month = monthStart(sp.month ?? "") ?? `${today.slice(0, 7)}-01`;
  const mine = await expenses(db, user.schoolId, { mine: user.id });

  if (!access.sees) {
    return (
      <>
        <PageHeader title="Expenses" description="Ask the school to pay for something, or to pay you back."><NewExpense categories={access.settings.expense_categories} today={today} /></PageHeader>
        <Mine rows={mine} />
      </>
    );
  }

  const [waiting, monthRows] = await Promise.all([
    expenses(db, user.schoolId, { status: ["pending", "approved"] }),
    expenses(db, user.schoolId, { from: month, to: monthEnd(month), status: ["approved", "paid"] }),
  ]);
  const cats = categoryTotals(monthRows);
  const total = monthRows.reduce((t, r) => t + r.amount_kobo, 0);
  const months = Array.from({ length: 12 }, (_, i) => {
    const [y, m] = today.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7);
  });

  return (
    <>
      <PageHeader title="Expenses" description={access.director ? "Approve what staff ask for, then mark it paid." : access.settings.accountant_limit_kobo != null ? `You can approve up to ${formatKobo(access.settings.accountant_limit_kobo)}; more needs the Director.` : "The Director approves; you mark them paid."}>
        <NewExpense categories={access.settings.expense_categories} today={today} />
      </PageHeader>

      <section className="mb-8">
        <h2 className="mb-3 font-heading text-lg font-semibold text-ink">To deal with</h2>
        {waiting.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">Nothing waiting.</p> : (
          <ul className="surface divide-y divide-border rounded-xl">
            {waiting.map((e) => (
              <Row key={e.id} e={e} who>
                {e.status === "pending" && <DecideExpense id={e.id} amount={e.amount_kobo} who={e.who ?? "staff"} canApprove={canDecideExpense(user.role, e.amount_kobo, access.settings.accountant_limit_kobo)} />}
                {e.status === "approved" && <PayExpense id={e.id} amount={e.amount_kobo} />}
              </Row>
            ))}
          </ul>
        )}
      </section>

      <section className="mb-8">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-heading text-lg font-semibold text-ink">{monthLabel(month)}</h2>
            <p className="text-sm text-muted-foreground">{monthRows.length} approved or paid · {formatKobo(total)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <nav aria-label="Month" className="flex max-w-full gap-1 overflow-x-auto">
              {months.slice(0, 6).map((m) => (
                <Link key={m} href={`/expenses?month=${m}`} aria-current={month.startsWith(m) ? "page" : undefined}
                  className={cn("whitespace-nowrap rounded-full px-3 py-1 text-sm", month.startsWith(m) ? "bg-brand text-primary-foreground" : "bg-muted text-ink hover:bg-muted/70")}>
                  {new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(new Date(`${m}-01T12:00:00Z`))}
                </Link>
              ))}
            </nav>
            <Button asChild variant="outline" size="sm"><a href={`/expenses/export?month=${month.slice(0, 7)}`} download><Download className="size-4" aria-hidden /> Excel</a></Button>
          </div>
        </div>
        {monthRows.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No approved expenses in {monthLabel(month)}.</p> : (
          <div className="grid gap-4 lg:grid-cols-[2fr_3fr]">
            <div className="surface rounded-xl p-5">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">By category</h3>
              <ul className="space-y-3">
                {cats.map((c) => (
                  <li key={c.category}>
                    <div className="flex items-baseline justify-between gap-3 text-sm"><span className="text-ink">{c.category}</span><span className="tabular-nums text-ink">{formatKobo(c.kobo)}</span></div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(2, Math.round((c.kobo / total) * 100))}%` }} /></div>
                  </li>
                ))}
              </ul>
            </div>
            <ul className="surface divide-y divide-border self-start rounded-xl">
              {monthRows.map((e) => <Row key={e.id} e={e} who />)}
            </ul>
          </div>
        )}
      </section>

      <Mine rows={mine} />
    </>
  );
}

function Mine({ rows }: { rows: ExpenseRow[] }) {
  return (
    <section>
      <h2 className="mb-3 font-heading text-lg font-semibold text-ink">My requests</h2>
      {rows.length === 0 ? (
        <EmptyState icon={<ReceiptText className="size-5" />} title="No requests yet" body="Bought something for the school? Ask for it here with a photo of the receipt, and you'll see when it's approved and paid." />
      ) : (
        <ul className="surface divide-y divide-border rounded-xl">
          {rows.map((e) => (
            <Row key={e.id} e={e}>
              {e.status === "pending" && (
                <ConfirmAction action={withdrawExpenseAction} fields={{ id: e.id }} title="Withdraw this request?" description={`${formatKobo(e.amount_kobo)} for ${e.category}.`} confirmLabel="Withdraw"
                  trigger={<Button variant="ghost" size="sm">Withdraw</Button>} />
              )}
            </Row>
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({ e, who, children }: { e: ExpenseRow; who?: boolean; children?: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 p-4">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{e.category}</span>
          <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", EXPENSE_TONE[e.status])}>{EXPENSE_STATUS_LABEL[e.status]}</span>
        </p>
        <p className="mt-0.5 line-clamp-2 text-sm text-ink">{e.description}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {day(e.spent_on)}{who && e.who ? ` · ${e.who}` : ""}{e.paid_method ? ` · paid by ${e.paid_method}` : ""}
          {e.receipt_path && <> · <a href={`/expenses/receipt/${e.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 font-medium text-brand hover:underline"><Paperclip className="size-3" aria-hidden />Receipt</a></>}
        </p>
        {e.decision_note && <p className="mt-1 text-xs text-muted-foreground">Note: {e.decision_note}</p>}
      </div>
      <span className="font-heading text-lg font-semibold tabular-nums text-ink">{formatKobo(e.amount_kobo)}</span>
      {children && <div className="flex w-full justify-end gap-2 sm:w-auto">{children}</div>}
    </li>
  );
}
