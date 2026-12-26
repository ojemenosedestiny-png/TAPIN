"use client";

import { useActionState, useState } from "react";
import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { markPayout, recordOpayBalance, revealAccount, saveWalletFees } from "./actions";

/** Shows the full account number for one approved payout (audited), so TapIn can send the transfer. */
export function RevealAccount({ payoutId }: { payoutId: string }) {
  const [number, setNumber] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (number) return <span className="font-mono text-sm text-ink">{number}</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
        setBusy(true);
        const r = await revealAccount(payoutId);
        setBusy(false);
        if (r.number) setNumber(r.number); else setError(r.error ?? "Couldn't show it.");
      }}><Eye className="size-4" /> Show account number</Button>
      {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
    </span>
  );
}

export function MarkPayout({ payoutId, action, label, amount }: { payoutId: string; action: "paid" | "failed"; label: string; amount: string }) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(markPayout, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant={action === "paid" ? "default" : "ghost"}>{label}</Button></DialogTrigger>
      <DialogContent>
        <form action={formAction} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{action === "paid" ? `Mark ${amount} as sent?` : "Mark this payout as failed?"}</DialogTitle>
            <DialogDescription>
              {action === "paid"
                ? "Only after the transfer has gone out from the Flutterwave account. The money leaves the ledger and the recipient gets a message."
                : "Use this when the bank rejected the transfer. The money goes back into the wallet."}
            </DialogDescription>
          </DialogHeader>
          <input type="hidden" name="payout_id" value={payoutId} />
          <input type="hidden" name="action" value={action} />
          <FormError state={state} />
          {action === "paid"
            ? <Field name="reference" label="Transfer reference" placeholder="From the bank or Flutterwave" error={e.reference} required autoFocus />
            : <Field name="note" label="What went wrong" placeholder="e.g. Account name didn't match" error={e.note} required autoFocus />}
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : action === "paid" ? "Mark paid" : "Mark failed"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function BalanceForm() {
  const [state, action, pending] = useActionState(recordOpayBalance, {});
  useActionFeedback(state);
  return (
    <form action={action} className="space-y-3" noValidate>
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <Field name="balance" label="Flutterwave balance now (₦)" inputMode="decimal" placeholder="e.g. 1250000.50" error={state.errors?.balance} className="w-60" />
        <Field name="note" label="Note (optional)" className="w-60" />
        <Button type="submit" disabled={pending}>{pending ? "Checking…" : "Check against the ledger"}</Button>
      </div>
    </form>
  );
}

export function FeesForm({ schoolId, feePercent, withdrawalNaira, feesPercent }: { schoolId: string; feePercent: number; withdrawalNaira: number; feesPercent: number }) {
  const [state, action, pending] = useActionState(saveWalletFees, {});
  useActionFeedback(state);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2" noValidate>
      <input type="hidden" name="school_id" value={schoolId} />
      <Field name="tapin_fee_percent" label="Vendor fee (%)" type="number" step="0.01" min={0} max={10} defaultValue={feePercent} error={state.errors?.tapin_fee_percent} className="w-32" />
      <Field name="withdrawal_fee" label="Withdrawal fee (₦)" type="number" min={0} max={1000} defaultValue={withdrawalNaira} error={state.errors?.withdrawal_fee} className="w-36" />
      <Field name="fees_percent" label="School fees (%)" type="number" step="0.01" min={0} max={10} defaultValue={feesPercent} error={state.errors?.fees_percent} className="w-32" />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>Save</Button>
      {state.errors?._form && <span className="text-xs text-red-700">{state.errors._form}</span>}
    </form>
  );
}
