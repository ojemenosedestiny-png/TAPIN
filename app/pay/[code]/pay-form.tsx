"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, type ActionState } from "@/components/forms/field";
import { payBill } from "./actions";

/** Any amount up to what's owed; the whole balance is filled in. */
export function PayForm({ code, owingNaira, minText }: { code: string; owingNaira: string; minText: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(payBill, {});
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <input type="hidden" name="code" value={code} />
      <Field
        name="amount" label="Amount to pay (₦)" inputMode="decimal" autoComplete="off" defaultValue={owingNaira}
        hint={`Pay it all, or part now and the rest later. ${minText}`} error={state.errors?.amount} required
      />
      <Button type="submit" className="motion-press h-11 w-full" disabled={pending}>{pending ? "Opening the payment page…" : "Pay now"}</Button>
      <p className="text-center text-xs text-muted-foreground">Card, bank transfer or USSD on Flutterwave&apos;s secure page. TapIn never sees your card.</p>
    </form>
  );
}
