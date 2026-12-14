"use client";

import { useActionState, useState } from "react";
import { Banknote, Pencil, Percent, Plus, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { addItem, adjustBill, recordPayment, saveDiscount, saveSchoolBank, saveTerm } from "./actions";

function useDialogAction(action: (prev: ActionState, fd: FormData) => Promise<ActionState>) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(action, {});
  useActionFeedback(state, () => setOpen(false));
  return { open, setOpen, state, run, pending, e: state.errors ?? {} };
}

export type TermRow = { id: string; name: string; due_on: string; reminders: boolean };

export function TermDialog({ existing }: { existing?: TermRow }) {
  const d = useDialogAction(saveTerm);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        {existing
          ? <Button variant="ghost" size="sm"><Pencil className="size-4" /> Edit term</Button>
          : <Button><Plus className="size-4" /> New term</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{existing ? `Edit ${existing.name}` : "New term"}</DialogTitle>
            <DialogDescription>Name the term and when fees are due. Parents are reminded a week before, on the day, then weekly until paid.</DialogDescription>
          </DialogHeader>
          {existing && <input type="hidden" name="id" value={existing.id} />}
          <FormError state={d.state} />
          <Field name="name" label="Term" placeholder="2026/2027 Second term" defaultValue={existing?.name} error={d.e.name} required autoFocus />
          <Field name="due_on" label="Fees due by" type="date" defaultValue={existing?.due_on} error={d.e.due_on} required />
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" name="reminders" defaultChecked={existing?.reminders ?? true} className="size-4 accent-[var(--brand)]" />
            Send reminders to parents with fees outstanding
          </label>
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : "Save term"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ItemDialog({ termId, classes }: { termId: string; classes: { id: string; name: string }[] }) {
  const d = useDialogAction(addItem);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button variant="outline"><Plus className="size-4" /> Add a fee</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Add a fee</DialogTitle>
            <DialogDescription>Tuition for a class, or an extra such as the bus or PTA levy for every class or one class. Discounts come off tuition only.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="term_id" value={termId} />
          <FormError state={d.state} />
          <div className="grid grid-cols-2 gap-3">
            <SelectField name="kind" label="Type" defaultValue="tuition" error={d.e.kind}>
              <option value="tuition">Tuition</option>
              <option value="extra">Extra</option>
            </SelectField>
            <SelectField name="class_id" label="For" defaultValue="" error={d.e.class_id}>
              <option value="">Every class</option>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </SelectField>
          </div>
          <Field name="label" label="Name on the bill" placeholder="Tuition" error={d.e.label} required />
          <Field name="amount" label="Amount (₦)" inputMode="decimal" placeholder="150,000" error={d.e.amount} required />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Adding…" : "Add fee"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PaymentDialog({ billId, child, outstanding }: { billId: string; child: string; outstanding: string }) {
  const d = useDialogAction(recordPayment);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button variant="outline" size="sm"><Banknote className="size-3.5" /> Payment</Button></DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Payment for {child}</DialogTitle>
            <DialogDescription>Money paid at the office or into the school&apos;s bank account. {outstanding} is outstanding.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="bill_id" value={billId} />
          <FormError state={d.state} />
          <SelectField name="method" label="Paid by" defaultValue="bank" error={d.e.method}>
            <option value="bank">Bank transfer</option>
            <option value="cash">Cash</option>
            <option value="pos">POS</option>
          </SelectField>
          <Field name="amount" label="Amount (₦)" inputMode="decimal" placeholder="50,000" error={d.e.amount} required autoFocus />
          <Field name="note" label="Note (optional)" placeholder="Teller or transfer reference" maxLength={200} error={d.e.note} />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : "Record payment"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AdjustDialog({ billId, child }: { billId: string; child: string }) {
  const d = useDialogAction(adjustBill);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button variant="ghost" size="sm"><SlidersHorizontal className="size-3.5" /> Adjust</Button></DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Change {child}&apos;s bill</DialogTitle>
            <DialogDescription>Add a charge (a uniform, a trip) or take something off (a bursary, a fee they don&apos;t need).</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="bill_id" value={billId} />
          <FormError state={d.state} />
          <SelectField name="direction" label="Change" defaultValue="charge" error={d.e.direction}>
            <option value="charge">Add a charge</option>
            <option value="reduce">Take off</option>
          </SelectField>
          <Field name="label" label="Name on the bill" placeholder="School uniform" error={d.e.label} required />
          <Field name="amount" label="Amount (₦)" inputMode="decimal" placeholder="15,000" error={d.e.amount} required />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : "Save"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DiscountDialog({ studentId, child, current }: { studentId: string; child: string; current?: { percent: number | null; amount: string | null; reason: string } }) {
  const d = useDialogAction(saveDiscount);
  const [type, setType] = useState<"percent" | "amount">(current?.amount ? "amount" : "percent");
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button variant="ghost" size="sm"><Percent className="size-3.5" /> Discount</Button></DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Discount for {child}</DialogTitle>
            <DialogDescription>Comes off tuition on every bill created from now on, e.g. for siblings or staff children.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="student_id" value={studentId} />
          <FormError state={d.state} />
          <SelectField name="type" label="Discount" value={type} onChange={(e) => setType(e.target.value as "percent" | "amount")} error={d.e.type}>
            <option value="percent">A percentage of tuition</option>
            <option value="amount">A fixed amount</option>
          </SelectField>
          <Field name="value" label={type === "percent" ? "Percent" : "Amount (₦)"} inputMode="decimal" placeholder={type === "percent" ? "10" : "20,000"}
            defaultValue={current ? String(current.percent ?? current.amount ?? "") : ""} error={d.e.value} required />
          <Field name="reason" label="Reason" placeholder="Sibling" defaultValue={current?.reason} error={d.e.reason} required />
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : "Save discount"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The school's bank account for fee payouts. The number is never shown again after saving (only the last 4 digits). */
export function SchoolBankDialog({ banks, current }: { banks: { code: string; name: string }[]; current: { bank_name: string; account_last4: string } | null }) {
  const d = useDialogAction(saveSchoolBank);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm"><Banknote className="size-4" /> {current ? "Change bank account" : "Add bank account"}</Button>
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>School bank account</DialogTitle>
            <DialogDescription>Fees paid online are sent here when you request a payout. TapIn keeps the number encrypted and only ever shows the last 4 digits.</DialogDescription>
          </DialogHeader>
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
