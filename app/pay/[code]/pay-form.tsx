"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, type ActionState } from "@/components/forms/field";
import { formatKobo, parseNairaToKobo } from "@/lib/money";
import { paymentFeeKobo, type FeeRule } from "@/lib/payment-fee";
import { payBill } from "./actions";

/** Any amount up to what's owed; the whole balance is filled in. The payment fee shows as the amount changes. */
export function PayForm({ code, owingNaira, minText, fee }: { code: string; owingNaira: string; minText: string; fee: FeeRule }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(payBill, {});
  const [amount, setAmount] = useState(owingNaira);
  const kobo = parseNairaToKobo(amount);
  const feeKobo = kobo ? paymentFeeKobo(kobo, fee) : 0;
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <input type="hidden" name="code" value={code} />
      <Field
        name="amount" label="Amount to pay (₦)" inputMode="decimal" autoComplete="off" defaultValue={owingNaira}
        onChange={(e) => setAmount((e.target as HTMLInputElement).value)}
        hint={`Pay it all, or part now and the rest later. ${minText}`} error={state.errors?.amount} required
      />
      {kobo && feeKobo > 0 ? (
        <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm text-ink" aria-live="polite">
          {formatKobo(kobo)} + {formatKobo(feeKobo)} payment fee. <span className="font-semibold">You pay {formatKobo(kobo + feeKobo)}</span>
        </p>
      ) : null}
      <Button type="submit" className="motion-press h-11 w-full" disabled={pending}>
        {pending ? "Opening the payment page…" : kobo && feeKobo > 0 ? `Pay ${formatKobo(kobo + feeKobo)}` : "Pay now"}
      </Button>
      <p className="text-center text-xs text-muted-foreground">Card, bank transfer or USSD on Flutterwave&apos;s secure page. TapIn never sees your card.{feeKobo > 0 ? " The payment fee covers Flutterwave's charge, so the school gets the full amount." : ""}</p>
    </form>
  );
}
