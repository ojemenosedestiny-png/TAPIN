import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, Printer, X } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKobo } from "@/lib/money";
import { maskAccount } from "@/lib/bank";
import { RUN_STATUS_LABEL, RUN_TONE, componentTotals, monthLabel } from "@/lib/payroll";
import { payAccess, runIn, runLines, type LineRow, type RunRow } from "@/lib/payroll-server";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { cn } from "@/lib/utils";
import { AdjustmentDialog, ReturnDialog } from "../../forms";
import { decideRunAction, refreshRunAction, removeAdjustmentAction, sendPayslipsAction, submitRunAction } from "../../actions";
import { NoPayAccess } from "../../no-access";

export const metadata: Metadata = { title: "Payroll" };

const dateTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" }).format(new Date(iso));

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSchoolArea("payroll");
  await requireFeature(user.schoolId, "payroll");
  const db = createAdminClient();
  const access = await payAccess(db, user);
  if (!access.sees) return <NoPayAccess />;
  const run = await runIn(db, user.schoolId, id);
  if (!run) notFound();
  const lines = await runLines(db, run.id);
  const draft = run.status === "draft";
  const totals = componentTotals(lines);
  const withPhone = lines.filter((l) => l.staff_id).length;

  return (
    <>
      <Link href="/payroll" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink print:hidden"><ArrowLeft className="size-4" aria-hidden /> Payroll</Link>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-muted-foreground">Payroll</p>
          <h1 className="flex flex-wrap items-center gap-3 font-heading text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">
            {monthLabel(run.month)}
            <span className={cn("rounded-full px-2.5 py-0.5 font-sans text-xs font-medium tracking-normal", RUN_TONE[run.status])}>{RUN_STATUS_LABEL[run.status]}</span>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground"><Timeline run={run} /></p>
        </div>
        <Actions run={run} director={access.director} staff={withPhone} />
      </div>

      {draft && run.returned_note && (
        <div role="note" className="mb-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-medium">Sent back by the Director</p>
          <p className="mt-1 whitespace-pre-line">{run.returned_note}</p>
        </div>
      )}

      <section className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Staff" value={String(run.staff_count)} />
        <Stat label="Gross" value={formatKobo(run.gross_kobo)} />
        <Stat label="Deductions" value={formatKobo(run.deductions_kobo)} />
        <Stat label="Net to pay" value={formatKobo(run.net_kobo)} strong />
      </section>
      {run.employer_kobo > 0 && <p className="-mt-3 mb-6 text-sm text-muted-foreground">The school also pays {formatKobo(run.employer_kobo)} employer pension.</p>}

      {lines.length === 0 ? (
        <p className="surface rounded-xl p-5 text-sm text-muted-foreground">Nobody on this payroll. Set each person&apos;s pay on <Link href="/payroll/staff" className="font-medium text-brand underline-offset-4 hover:underline">Staff pay</Link>, then update this payroll.</p>
      ) : (
        <section className="surface mb-8 overflow-hidden rounded-xl">
          <div className="hidden grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_repeat(3,minmax(0,1fr))_minmax(0,1.2fr)] gap-3 border-b border-border bg-muted/40 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground md:grid">
            <span>Staff</span><span>Attendance</span><span className="text-right">Gross</span><span className="text-right">Deductions</span><span className="text-right">Net</span><span>Paid by</span>
          </div>
          <ul className="divide-y divide-border">
            {lines.map((l) => <Line key={l.id} l={l} run={run} draft={draft} />)}
          </ul>
        </section>
      )}

      {lines.length > 0 && (
        <section className="surface rounded-xl p-5">
          <h2 className="mb-3 font-heading text-lg font-semibold text-ink">Totals by item</h2>
          <div className="grid gap-x-10 gap-y-5 sm:grid-cols-2">
            {([["Earnings", totals.filter((t) => t.kind !== "deduction"), run.gross_kobo, "Gross"], ["Deductions", totals.filter((t) => t.kind === "deduction"), run.deductions_kobo, "Total deductions"]] as const).map(([title, list, sum, label]) => (
              <div key={title}>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
                <dl className="text-sm">
                  {list.length === 0 && <p className="py-1 text-muted-foreground">None</p>}
                  {list.map((t) => (
                    <div key={`${t.kind}:${t.name}`} className="flex items-baseline justify-between gap-3 border-b border-border/60 py-1.5">
                      <dt className="text-muted-foreground">{t.name}</dt><dd className="tabular-nums text-ink">{formatKobo(t.kobo)}</dd>
                    </div>
                  ))}
                  <div className="flex items-baseline justify-between gap-3 py-1.5 font-medium"><dt className="text-ink">{label}</dt><dd className="tabular-nums text-ink">{formatKobo(sum)}</dd></div>
                </dl>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Attendance is from staff card taps for {monthLabel(run.month)} up to when the payroll was last worked out. It is for information and doesn&apos;t change pay.</p>
        </section>
      )}
    </>
  );
}

function Timeline({ run }: { run: RunRow }) {
  const parts = [`Started ${dateTime(run.created_at)}`];
  if (run.submitted_at) parts.push(`submitted ${dateTime(run.submitted_at)}`);
  if (run.approved_at) parts.push(`approved ${dateTime(run.approved_at)}`);
  if (run.paid_at) parts.push(`paid ${dateTime(run.paid_at)}`);
  if (run.payslips_sent_at) parts.push(`payslips sent ${dateTime(run.payslips_sent_at)}`);
  return <>{parts.join(" · ")}</>;
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("surface rounded-xl p-4", strong && "ring-2 ring-brand/30")}>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("mt-1 font-heading font-semibold tabular-nums text-ink", strong ? "text-2xl" : "text-xl")}>{value}</p>
    </div>
  );
}

function Actions({ run, director, staff }: { run: RunRow; director: boolean; staff: number }) {
  const f = { run_id: run.id };
  const exportLink = <Button asChild variant="outline"><a href={`/payroll/run/${run.id}/export`} download><Download className="size-4" aria-hidden /> Bank file</a></Button>;
  const print = <Button asChild variant="outline"><Link href={`/payroll/run/${run.id}/payslips`}><Printer className="size-4" aria-hidden /> Payslips</Link></Button>;
  if (run.status === "draft") {
    return (
      <div className="flex shrink-0 flex-wrap gap-2 print:hidden">
        <ConfirmAction action={decideRunAction} fields={{ ...f, action: "cancel" }} title="Cancel this payroll?" description="It's kept for the record, and you can start this month again." confirmLabel="Cancel payroll"
          trigger={<Button variant="ghost">Cancel</Button>} />
        <ConfirmAction action={refreshRunAction} fields={f} destructive={false} title="Work it out again?" description="Everyone's pay is taken again from their current set-up and attendance. One-off changes stay." confirmLabel="Update"
          trigger={<Button variant="outline">Update from pay set-up</Button>} />
        <ConfirmAction action={submitRunAction} fields={f} destructive={false} title="Submit for approval?" description="The payroll locks and the Director is sent a WhatsApp to approve it. If they send it back, you can change it again." confirmLabel="Submit"
          trigger={<Button>Submit for approval</Button>} />
      </div>
    );
  }
  if (run.status === "submitted") {
    return director ? (
      <div className="flex shrink-0 flex-wrap gap-2 print:hidden">
        <ReturnDialog runId={run.id} />
        <ConfirmAction action={decideRunAction} fields={{ ...f, action: "approve" }} destructive={false} title={`Approve ${monthLabel(run.month)}?`}
          description={`${run.staff_count} staff, ${formatKobo(run.net_kobo)} net. Approving lets the Accountant download the bank file and send payslips. TapIn doesn't move any money.`} confirmLabel="Approve"
          trigger={<Button>Approve</Button>} />
      </div>
    ) : <p className="text-sm text-muted-foreground print:hidden">Waiting for the Director to approve.</p>;
  }
  if (run.status === "approved" || run.status === "paid") {
    return (
      <div className="flex shrink-0 flex-wrap gap-2 print:hidden">
        {print}
        {exportLink}
        <ConfirmAction action={sendPayslipsAction} fields={f} destructive={false} title="Send payslips by WhatsApp?"
          description={`Each of the ${staff} staff on this payroll with a phone number gets one WhatsApp with their net pay and a private link to their payslip (it works for 30 days). Anyone already sent isn't sent again.`}
          confirmLabel="Send payslips" trigger={<Button variant={run.payslips_sent_at ? "outline" : "default"}>{run.payslips_sent_at ? "Send to anyone missed" : "Send payslips"}</Button>} />
        {run.status === "approved" && (
          <ConfirmAction action={decideRunAction} fields={{ ...f, action: "paid" }} destructive={false} title="Mark as paid?" description="Do this once the school has paid everyone (by bank or cash). It's only a record: TapIn doesn't move money." confirmLabel="Mark paid"
            trigger={<Button>Mark paid</Button>} />
        )}
      </div>
    );
  }
  return null;
}

function Line({ l, run, draft }: { l: LineRow; run: RunRow; draft: boolean }) {
  const a = l.attendance;
  return (
    <li className="grid gap-x-3 gap-y-2 px-4 py-3 md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_repeat(3,minmax(0,1fr))_minmax(0,1.2fr)] md:items-start">
      <div className="min-w-0">
        <p className="flex items-center gap-2 font-medium text-ink">{l.staff_name}{draft && <AdjustmentDialog runId={run.id} lineId={l.id} name={l.staff_name} />}</p>
        <p className="text-xs text-muted-foreground">Basic {formatKobo(l.basic_kobo)}{l.items.length ? ` · ${l.items.map((i) => i.name).join(", ")}` : ""}</p>
        {l.adjustments.length > 0 && (
          <ul className="mt-1 space-y-0.5">
            {l.adjustments.map((adj, i) => (
              <li key={i} className="flex items-start gap-1.5 text-xs">
                <span className={cn("shrink-0 whitespace-nowrap font-medium tabular-nums", adj.kind === "bonus" ? "text-emerald-800" : "text-red-800")}>{adj.kind === "bonus" ? "+" : "−"}{formatKobo(adj.kobo)}</span>
                <span className="min-w-0 text-muted-foreground">{adj.label}</span>
                {draft && (
                  <ConfirmAction action={removeAdjustmentAction} fields={{ run_id: run.id, line_id: l.id, at: String(i) }} title="Remove this change?" description={`${adj.label}: ${formatKobo(adj.kobo)}`} confirmLabel="Remove"
                    trigger={<button type="button" className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-ink" aria-label={`Remove ${adj.label}`}><X className="size-3" /></button>} />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="text-sm text-muted-foreground">
        {a.school_days ? (
          <>
            <span className="md:hidden">Attendance: </span>
            <span className="text-ink">{a.present}</span> of {a.school_days} days
            {(a.late || a.absent) ? <span className="block text-xs">{a.late ? `${a.late} late` : ""}{a.late && a.absent ? " · " : ""}{a.absent ? `${a.absent} absent` : ""}</span> : null}
          </>
        ) : <span className="text-xs">No card taps yet</span>}
      </div>
      <Money label="Gross" v={l.gross_kobo} />
      <Money label="Deductions" v={l.deductions_kobo} muted />
      <Money label="Net" v={l.net_kobo} strong />
      <div className="text-sm">
        {l.method === "cash" ? <span className="text-muted-foreground">Cash</span>
          : l.account_last4 ? <span className="text-ink">{l.bank_name}<span className="block text-xs text-muted-foreground">{maskAccount(l.account_last4)}</span></span>
            : <span className="font-medium text-amber-800">No bank account</span>}
      </div>
    </li>
  );
}

function Money({ label, v, strong, muted }: { label: string; v: number; strong?: boolean; muted?: boolean }) {
  return (
    <p className="flex justify-between text-sm tabular-nums md:block md:text-right">
      <span className="text-muted-foreground md:hidden">{label}</span>
      <span className={cn(strong ? "font-semibold text-ink" : muted ? "text-muted-foreground" : "text-ink")}>{formatKobo(v)}</span>
    </p>
  );
}
