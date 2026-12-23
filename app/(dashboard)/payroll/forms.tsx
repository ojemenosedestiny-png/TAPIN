"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { Banknote, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField, useActionFeedback, withSuccessToast, type ActionState } from "@/components/forms/field";
import { formatKobo } from "@/lib/money";
import { monthLabel, nairaInput, percentInput, type PayComponent, type PaySettings } from "@/lib/payroll";
import {
  addAdjustmentAction, decideRunAction, saveComponentAction, saveSettingsAction, saveStaffBankAction, saveStaffPayAction, startRunAction,
} from "./actions";

export const textarea = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

function useDialogAction(action: (prev: ActionState, fd: FormData) => Promise<ActionState>) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(action, {});
  useActionFeedback(state, () => setOpen(false));
  return { open, setOpen, state, run, pending, e: state.errors ?? {} };
}

function Check({ name, label, hint, defaultChecked, disabled }: { name: string; label: string; hint?: string; defaultChecked?: boolean; disabled?: boolean }) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" name={name} defaultChecked={defaultChecked} disabled={disabled} className="mt-0.5 size-4 accent-[var(--brand)]" />
      <span><span className="font-medium text-ink">{label}</span>{hint && <span className="block text-muted-foreground">{hint}</span>}</span>
    </label>
  );
}

// ------------------------------------------------------------------ start a run

export function StartRun({ months, taken }: { months: string[]; taken: string[] }) {
  const router = useRouter();
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await withSuccessToast(startRunAction)(prev, fd);
    const id = (r.data as { id?: string } | undefined)?.id;
    if (id) router.push(`/payroll/run/${id}`);
    return r;
  }, {});
  const free = months.filter((m) => !taken.includes(m));
  return (
    <form action={run} className="flex flex-wrap items-end gap-2">
      <SelectField name="month" label="Month" defaultValue={(free.includes(months[1]) ? months[1] : free[0] ?? "").slice(0, 7)} error={state.errors?.month} className="w-48">
        {months.map((m) => <option key={m} value={m.slice(0, 7)} disabled={taken.includes(m)}>{monthLabel(m)}{taken.includes(m) ? " (started)" : ""}</option>)}
      </SelectField>
      <Button type="submit" disabled={pending || !free.length}><Plus className="size-4" aria-hidden /> {pending ? "Working out pay…" : "Start payroll"}</Button>
      <div className="basis-full"><FormError state={state} /></div>
    </form>
  );
}

// ------------------------------------------------------------------ settings

export function SettingsForm({ s, director }: { s: PaySettings; director: boolean }) {
  const [state, run, pending] = useActionState(saveSettingsAction, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <form action={run} className="space-y-6">
      <FormError state={state} />
      <fieldset className="space-y-3">
        <legend className="mb-2 font-medium text-ink">Pension</legend>
        <Check name="pension_on" label="Take pension from pay" hint="Worked out on basic, housing and transport, as the Pension Reform Act sets out." defaultChecked={s.pension_on} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field name="pension_employee" label="Staff pay (%)" inputMode="decimal" defaultValue={percentInput(s.pension_employee_bps)} error={e.pension_employee} />
          <Field name="pension_employer" label="School adds (%)" inputMode="decimal" defaultValue={percentInput(s.pension_employer_bps)} error={e.pension_employer} hint="Shown on the payslip and in the totals, not taken from pay." />
        </div>
      </fieldset>
      <div className="space-y-1.5">
        <Label htmlFor="payslip_note">Note on every payslip</Label>
        <textarea id="payslip_note" name="payslip_note" rows={2} maxLength={300} className={textarea} defaultValue={s.payslip_note ?? ""} placeholder="For example: Questions about your pay? See the bursar." />
        {e.payslip_note && <p className="text-sm text-red-700">{e.payslip_note}</p>}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="categories">Expense categories</Label>
        <textarea id="categories" name="categories" rows={9} className={textarea} defaultValue={s.expense_categories.join("\n")} />
        <p className="text-xs text-muted-foreground">One per line.</p>
        {e.categories && <p className="text-sm text-red-700">{e.categories}</p>}
      </div>
      <fieldset className="space-y-3">
        <legend className="mb-2 font-medium text-ink">Approvals{!director && <span className="ml-2 text-xs font-normal text-muted-foreground">(set by the Director)</span>}</legend>
        <Check name="limit_on" label="The Accountant may approve small expenses alone" defaultChecked={s.accountant_limit_kobo != null} disabled={!director} />
        <Field name="limit" label="Up to (₦)" inputMode="decimal" defaultValue={nairaInput(s.accountant_limit_kobo)} error={e.limit} disabled={!director} className="sm:w-64" />
        <Check name="admins_see_pay" label="School admins may see salaries" hint="Off: only the Director and the Accountant see pay." defaultChecked={s.admins_see_pay} disabled={!director} />
      </fieldset>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save settings"}</Button>
    </form>
  );
}

export function ComponentDialog({ existing }: { existing?: PayComponent }) {
  const d = useDialogAction(saveComponentAction);
  const [calc, setCalc] = useState<"fixed" | "percent">(existing?.calc ?? "fixed");
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        {existing ? <Button variant="ghost" size="sm" aria-label={`Edit ${existing.name}`}><Pencil className="size-4" /></Button> : <Button variant="outline"><Plus className="size-4" /> Add</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{existing ? `Edit ${existing.name}` : "Add an allowance or deduction"}</DialogTitle>
            <DialogDescription>The amount here is the default for everyone; you can change it for each person on their pay page.</DialogDescription>
          </DialogHeader>
          {existing && <input type="hidden" name="id" value={existing.id} />}
          <FormError state={d.state} />
          <Field name="name" label="Name" placeholder="Housing, Transport, Tax, Loan…" defaultValue={existing?.name} error={d.e.name} required />
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField name="kind" label="Type" defaultValue={existing?.kind ?? "allowance"}>
              <option value="allowance">Allowance (adds to pay)</option>
              <option value="deduction">Deduction (taken from pay)</option>
            </SelectField>
            <SelectField name="calc" label="Worked out as" value={calc} onChange={(ev) => setCalc(ev.target.value as "fixed" | "percent")}>
              <option value="fixed">A fixed amount</option>
              <option value="percent">A % of basic pay</option>
            </SelectField>
          </div>
          <Field key={calc} name="amount" label={calc === "fixed" ? "Default amount (₦)" : "Default % of basic"} inputMode="decimal"
            defaultValue={existing ? (calc === "fixed" ? nairaInput(existing.default_kobo) : percentInput(existing.default_bps)) : ""} error={d.e.amount}
            hint={calc === "fixed" ? "Leave empty for none by default." : "For example 20 for 20%."} />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : "Save"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ one person's pay

export function StaffPayForm({ staffId, basic, method, onPayroll, items, comps }: {
  staffId: string; basic: number; method: "bank" | "cash"; onPayroll: boolean; items: Record<string, number>; comps: PayComponent[];
}) {
  const [state, run, pending] = useActionState(saveStaffPayAction, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <form action={run} className="space-y-5">
      <input type="hidden" name="staff_id" value={staffId} />
      <FormError state={state} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="basic" label="Basic pay a month (₦)" inputMode="decimal" defaultValue={nairaInput(basic)} error={e.basic} required />
        <SelectField name="method" label="Paid by" defaultValue={method} error={e.method}>
          <option value="bank">Bank transfer</option>
          <option value="cash">Cash</option>
        </SelectField>
      </div>
      {comps.length > 0 && (
        <fieldset>
          <legend className="mb-1 font-medium text-ink">Allowances and deductions</legend>
          <p className="mb-3 text-sm text-muted-foreground">Leave a box empty to use the school&apos;s default. Enter 0 for none.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {comps.map((c) => (
              <Field key={c.id} name={`c_${c.id}`} label={`${c.name} (${c.kind === "deduction" ? "deduction, " : ""}${c.calc === "percent" ? "% of basic" : "₦"})`} inputMode="decimal"
                defaultValue={items[c.id] == null ? "" : c.calc === "percent" ? String(items[c.id] / 100) : String(items[c.id] / 100)}
                placeholder={c.calc === "percent" ? `${c.default_bps / 100}% (default)` : c.default_kobo ? `${formatKobo(c.default_kobo)} (default)` : "None"}
                error={e[`c_${c.id}`]} />
            ))}
          </div>
        </fieldset>
      )}
      <Check name="on_payroll" label="Include in the monthly payroll" defaultChecked={onPayroll} />
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save pay"}</Button>
    </form>
  );
}

export function StaffBankDialog({ staffId, banks, current }: { staffId: string; banks: { code: string; name: string }[]; current: { name: string; last4: string } | null }) {
  const d = useDialogAction(saveStaffBankAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm"><Banknote className="size-4" /> {current ? "Change account" : "Add bank account"}</Button>
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Salary account</DialogTitle>
            <DialogDescription>TapIn keeps the number encrypted and only ever shows the bank and the last 4 digits. The full number appears only in the bank file.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="staff_id" value={staffId} />
          <FormError state={d.state} />
          <SelectField name="bank_code" label="Bank" defaultValue="" error={d.e.bank_code}>
            <option value="" disabled>Choose the bank</option>
            {banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
          </SelectField>
          <Field name="account_number" label="Account number" inputMode="numeric" autoComplete="off" placeholder="10 digits" error={d.e.account_number} required />
          <Field name="account_name" label="Name on the account" placeholder="As the bank shows it" error={d.e.account_name} required />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : "Save account"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ a run

export function AdjustmentDialog({ runId, lineId, name }: { runId: string; lineId: string; name: string }) {
  const d = useDialogAction(addAdjustmentAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs"><Plus className="size-3.5" /> One-off</Button>
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>One-off change for {name}</DialogTitle>
            <DialogDescription>Only for this month: a bonus, overtime, a salary advance being paid back, a lateness deduction…</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="run_id" value={runId} />
          <input type="hidden" name="line_id" value={lineId} />
          <FormError state={d.state} />
          <SelectField name="kind" label="Type" defaultValue="bonus">
            <option value="bonus">Addition</option>
            <option value="deduction">Deduction</option>
          </SelectField>
          <Field name="label" label="Reason" placeholder="Overtime for inter-house sports" error={d.e.label} required />
          <Field name="amount" label="Amount (₦)" inputMode="decimal" error={d.e.amount} required />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : "Save"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Send back to the preparer with a note (the Director). */
export function ReturnDialog({ runId }: { runId: string }) {
  const d = useDialogAction(decideRunAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button variant="outline">Send back</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Send the payroll back</DialogTitle>
            <DialogDescription>It goes back to being prepared, with your note at the top, so it can be changed and submitted again.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="run_id" value={runId} />
          <input type="hidden" name="action" value="return" />
          <FormError state={d.state} />
          <div className="space-y-1.5">
            <Label htmlFor="note">What needs changing</Label>
            <textarea id="note" name="note" rows={3} maxLength={500} className={textarea} required />
            {d.e.note && <p className="text-sm text-red-700">{d.e.note}</p>}
          </div>
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Sending…" : "Send back"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
