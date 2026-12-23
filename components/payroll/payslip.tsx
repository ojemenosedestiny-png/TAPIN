import type { SchoolBrand } from "@/lib/brand";
import type { PayslipView } from "@/lib/payroll-server";
import { formatKobo } from "@/lib/money";
import { maskAccount } from "@/lib/bank";
import { monthEnd, monthLabel } from "@/lib/payroll";
import { SchoolLogo } from "@/components/brand/school-logo";
import { cn } from "@/lib/utils";

const dateText = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d.slice(0, 10)}T12:00:00Z`));

/**
 * One payslip: an A4 page when printed (one per page), a clear card on screen. The school's logo, name and
 * address head it. Shows only the bank and last 4 digits of the account.
 */
export function Payslip({ v, brand, address, className }: { v: PayslipView; brand: Pick<SchoolBrand, "name" | "logo" | "motto"> | null; address?: string | null; className?: string }) {
  const l = v.line;
  const earnings = [{ name: "Basic pay", kobo: l.basic_kobo }, ...l.items.filter((i) => i.kind === "allowance"), ...l.adjustments.filter((a) => a.kind === "bonus").map((a) => ({ name: a.label, kobo: a.kobo }))];
  const deductions = [...l.items.filter((i) => i.kind === "deduction"), ...l.adjustments.filter((a) => a.kind === "deduction").map((a) => ({ name: a.label, kobo: a.kobo }))];
  const a = l.attendance;
  return (
    <article className={cn("payslip surface rounded-2xl p-5 sm:p-7 print:break-after-page print:rounded-none print:border-0 print:p-0 print:shadow-none", className)}>
      <div className="flex items-start gap-4 border-b-2 border-brand pb-4">
        {brand && <SchoolLogo brand={brand} className="size-12 sm:size-14" />}
        <div className="min-w-0 flex-1">
          <p className="font-heading text-lg font-semibold leading-tight text-ink sm:text-xl">{brand?.name ?? "School"}</p>
          {address && <p className="text-xs text-muted-foreground">{address}</p>}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-xs font-semibold uppercase tracking-wide text-brand">Payslip</p>
          <p className="text-sm font-medium text-ink">{monthLabel(v.month)}</p>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        <Item label="Name" value={l.staff_name} wide />
        <Item label="Pay period" value={`${dateText(v.month)} – ${dateText(monthEnd(v.month))}`} wide />
        <Item label="Paid by" value={l.method === "cash" ? "Cash" : l.account_last4 ? `${l.bank_name ?? "Bank"} ${maskAccount(l.account_last4)}` : "Bank transfer"} />
        <Item label="Status" value={v.status === "paid" ? `Paid${v.paidAt ? ` ${dateText(v.paidAt)}` : ""}` : "Approved"} />
      </dl>

      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        <Table title="Earnings" rows={earnings} total={l.gross_kobo} totalLabel="Gross pay" />
        <Table title="Deductions" rows={deductions} total={l.deductions_kobo} totalLabel="Total deductions" />
      </div>

      <div className="mt-5 flex items-center justify-between rounded-xl bg-brand-light px-4 py-3 print:border print:border-black print:bg-transparent">
        <span className="font-medium text-ink">Net pay</span>
        <span className="font-heading text-2xl font-semibold tabular-nums text-ink">{formatKobo(l.net_kobo)}</span>
      </div>

      <div className="mt-4 flex flex-wrap justify-between gap-x-6 gap-y-1 text-xs text-muted-foreground">
        {l.employer_pension_kobo > 0 && <span>The school also paid {formatKobo(l.employer_pension_kobo)} into your pension.</span>}
        {a.school_days ? <span>Attendance (card taps): {a.present} of {a.school_days} days{a.late ? `, ${a.late} late` : ""}</span> : null}
      </div>
      {v.note && <p className="mt-4 border-t border-border pt-3 text-sm text-ink">{v.note}</p>}
    </article>
  );
}

function Item({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cn(wide && "col-span-2 sm:col-span-2")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium text-ink">{value}</dd>
    </div>
  );
}

function Table({ title, rows, total, totalLabel }: { title: string; rows: { name: string; kobo: number }[]; total: number; totalLabel: string }) {
  return (
    <section className="break-inside-avoid">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      <table className="w-full border-collapse text-sm">
        <tbody>
          {rows.length === 0 && <tr><td className="border-b border-border py-1.5 text-muted-foreground">None</td><td className="border-b border-border" /></tr>}
          {rows.map((r, i) => (
            <tr key={`${r.name}:${i}`}>
              <td className="border-b border-border py-1.5 pr-3">{r.name}</td>
              <td className="border-b border-border py-1.5 text-right tabular-nums">{formatKobo(r.kobo)}</td>
            </tr>
          ))}
          <tr>
            <td className="py-1.5 pr-3 font-semibold text-ink">{totalLabel}</td>
            <td className="py-1.5 text-right font-semibold tabular-nums text-ink">{formatKobo(total)}</td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
