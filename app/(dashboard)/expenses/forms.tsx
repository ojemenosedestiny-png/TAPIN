"use client";

import { useActionState, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { formatKobo } from "@/lib/money";
import { createExpenseAction, decideExpenseAction, payExpenseAction } from "./actions";

const textarea = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

function useDialogAction(action: (prev: ActionState, fd: FormData) => Promise<ActionState>) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(action, {});
  useActionFeedback(state, () => setOpen(false));
  return { open, setOpen, state, run, pending, e: state.errors ?? {} };
}

export function NewExpense({ categories, today }: { categories: string[]; today: string }) {
  const d = useDialogAction(createExpenseAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button><Plus className="size-4" aria-hidden /> Ask for an expense</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Ask for an expense</DialogTitle>
            <DialogDescription>For something you bought or need to buy for the school. Add a photo of the receipt if you have one.</DialogDescription>
          </DialogHeader>
          <FormError state={d.state} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field name="spent_on" label="Date" type="date" defaultValue={today} max={today} error={d.e.spent_on} required />
            <Field name="amount" label="Amount (₦)" inputMode="decimal" error={d.e.amount} required />
          </div>
          <SelectField name="category" label="Category" defaultValue="" error={d.e.category}>
            <option value="" disabled>Choose a category</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </SelectField>
          <div className="space-y-1.5">
            <Label htmlFor="description">What it was for</Label>
            <textarea id="description" name="description" rows={3} maxLength={500} className={textarea} required aria-invalid={!!d.e.description} />
            {d.e.description && <p className="text-sm text-red-700">{d.e.description}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="receipt">Receipt (optional)</Label>
            <Input id="receipt" name="receipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" aria-invalid={!!d.e.receipt} />
            <p className="text-xs text-muted-foreground">A photo or PDF, up to 5 MB. Only the Director and the Accountant can open it.</p>
            {d.e.receipt && <p className="text-sm text-red-700">{d.e.receipt}</p>}
          </div>
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Sending…" : "Send for approval"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DecideExpense({ id, amount, who, canApprove }: { id: string; amount: number; who: string; canApprove: boolean }) {
  const d = useDialogAction(decideExpenseAction);
  const [decision, setDecision] = useState<"approve" | "reject">(canApprove ? "approve" : "reject");
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button size="sm">Decide</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{formatKobo(amount)} for {who}</DialogTitle>
            <DialogDescription>{canApprove ? "Approve it to be paid, or reject it with a reason." : "This is above what the Accountant may approve alone, so only the Director can approve it. You can still reject it."}</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={d.state} />
          <fieldset className="flex gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="radio" name="decision" value="approve" checked={decision === "approve"} onChange={() => setDecision("approve")} disabled={!canApprove} className="accent-[var(--brand)]" /> Approve</label>
            <label className="flex items-center gap-2"><input type="radio" name="decision" value="reject" checked={decision === "reject"} onChange={() => setDecision("reject")} className="accent-[var(--brand)]" /> Reject</label>
          </fieldset>
          <div className="space-y-1.5">
            <Label htmlFor={`note-${id}`}>{decision === "reject" ? "Reason" : "Note (optional)"}</Label>
            <textarea id={`note-${id}`} name="note" rows={2} maxLength={300} className={textarea} />
            {d.e.note && <p className="text-sm text-red-700">{d.e.note}</p>}
          </div>
          <DialogFooter><Button type="submit" variant={decision === "reject" ? "destructive" : "default"} disabled={d.pending}>{d.pending ? "Saving…" : decision === "approve" ? "Approve" : "Reject"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PayExpense({ id, amount }: { id: string; amount: number }) {
  const d = useDialogAction(payExpenseAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline">Mark paid</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Mark {formatKobo(amount)} paid</DialogTitle>
            <DialogDescription>Once the money has been given or sent. This is a record only: TapIn doesn&apos;t move money.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={d.state} />
          <SelectField name="method" label="Paid by" defaultValue="cash" error={d.e.method}>
            <option value="cash">Cash</option>
            <option value="transfer">Bank transfer</option>
            <option value="other">Other</option>
          </SelectField>
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : "Mark paid"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
