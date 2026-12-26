"use client";

import { useActionState, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, useActionFeedback, withSuccessToast } from "@/components/forms/field";
import { Label } from "@/components/ui/label";
import { generateInvoices, savePaymentFee, savePlatformSettings, saveSchoolPricing, saveWebsitePrices, setInvoiceStatus, setOrderStatus, setSchoolOrderStatus } from "./actions";
import { formatKobo } from "@/lib/money";
import { paymentFeeKobo, type FeeRule } from "@/lib/payment-fee";

type Pricing = { id: string; name: string; price_per_student: number; setup_fee: number; price_per_sms: number; billing_start: string | null; billing_email: string | null };

export function PricingDialog({ school }: { school: Pricing }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(saveSchoolPricing, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Pricing for ${school.name}`}><Pencil className="size-4" /> Pricing</Button>
      </DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Pricing: {school.name}</DialogTitle>
            <DialogDescription>Amounts in naira. Invoices start from the billing start month.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="school_id" value={school.id} />
          <FormError state={state} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field name="price_per_student" label="Per student / month" type="number" min={0} step="0.01" defaultValue={school.price_per_student} error={e.price_per_student} />
            <Field name="setup_fee" label="Setup fee (once)" type="number" min={0} step="0.01" defaultValue={school.setup_fee} error={e.setup_fee} />
            <Field name="price_per_sms" label="Per message (0 = included)" type="number" min={0} step="0.01" defaultValue={school.price_per_sms} error={e.price_per_sms} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field name="billing_start" label="Billing starts" type="date" defaultValue={school.billing_start ?? ""} error={e.billing_start} />
            <Field name="billing_email" label="Invoices go to (email)" type="email" defaultValue={school.billing_email ?? ""} error={e.billing_email} />
          </div>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save pricing"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GenerateInvoices({ defaultMonth, schools }: { defaultMonth: string; schools: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(generateInvoices, {});
  useActionFeedback(state);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="space-y-1.5">
        <Label htmlFor="period">Month</Label>
        <input id="period" name="period" type="month" defaultValue={defaultMonth}
          className="h-9 rounded-md border border-input bg-card px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="invoice-school">School</Label>
        <select id="invoice-school" name="school_id" defaultValue=""
          className="h-9 w-48 rounded-md border border-input bg-card px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <option value="">All schools</option>
          {schools.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      <Button type="submit" disabled={pending}>{pending ? "Issuing…" : "Issue invoices"}</Button>
      <FormError state={state} />
    </form>
  );
}

export function InvoiceStatusButton({ id, status, label, variant = "outline" }: { id: string; status: "paid" | "void" | "issued"; label: string; variant?: "outline" | "ghost" }) {
  // The button disappears once the status changes, so confirm straight from the action.
  const [, action, pending] = useActionState(withSuccessToast(setInvoiceStatus), {});
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <Button type="submit" size="sm" variant={variant} disabled={pending}>{label}</Button>
    </form>
  );
}

type Platform = { business_name: string; address: string | null; email: string | null; phone: string | null; bank_details: string | null; invoice_prefix: string };

export function PlatformSettingsForm({ settings }: { settings: Platform }) {
  const [state, action, pending] = useActionState(savePlatformSettings, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_140px]">
        <Field name="business_name" label="Business name" defaultValue={settings.business_name} error={e.business_name} required />
        <Field name="invoice_prefix" label="Invoice prefix" defaultValue={settings.invoice_prefix} error={e.invoice_prefix} />
      </div>
      <Field name="address" label="Address" defaultValue={settings.address ?? ""} error={e.address} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field name="email" label="Email" type="email" defaultValue={settings.email ?? ""} error={e.email} />
        <Field name="phone" label="Phone" defaultValue={settings.phone ?? ""} error={e.phone} />
      </div>
      <Field name="bank_details" label="Pay to (bank, account name, account number)" defaultValue={settings.bank_details ?? ""} error={e.bank_details} />
      <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save business details"}</Button>
    </form>
  );
}

export function OrderStatusButtons({ id }: { id: string }) {
  const [state, action, pending] = useActionState(withSuccessToast(setOrderStatus), {});
  useActionFeedback(state);
  return (
    <form action={action} className="inline-flex gap-1">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" name="status" value="paid" size="sm" variant="outline" disabled={pending}>Mark paid</Button>
      <Button type="submit" name="status" value="cancelled" size="sm" variant="ghost" disabled={pending}>Cancel</Button>
    </form>
  );
}

/** A school's card and kiosk order: what TapIn can do next. */
export function SchoolOrderButtons({ id, status }: { id: string; status: "awaiting_payment" | "paid" }) {
  const [state, action, pending] = useActionState(withSuccessToast(setSchoolOrderStatus), {});
  useActionFeedback(state);
  return (
    <form action={action} className="inline-flex gap-1"
      onSubmit={(e) => { const v = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value"); if (v === "cancelled" && !window.confirm("Cancel this order and void its invoice?")) e.preventDefault(); }}>
      <input type="hidden" name="id" value={id} />
      {status === "awaiting_payment" ? (
        <>
          <Button type="submit" name="status" value="paid" size="sm" variant="outline" disabled={pending}>Mark paid</Button>
          <Button type="submit" name="status" value="cancelled" size="sm" variant="ghost" disabled={pending}>Cancel</Button>
        </>
      ) : <Button type="submit" name="status" value="delivered" size="sm" variant="outline" disabled={pending}>Mark delivered</Button>}
    </form>
  );
}

type WebPrices = { live_within_days: number | null; whatsapp: string | null; assistant_whatsapp: string | null };

/** Website details. The plans and prices the website shows come from the Pricing page. */
export function WebsitePricesForm({ prices }: { prices: WebPrices }) {
  const [state, action, pending] = useActionState(saveWebsitePrices, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const v = (n: number | null) => (n === null ? "" : n);
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field name="live_within_days" label="Live within (days)" type="number" min={1} max={365} defaultValue={v(prices.live_within_days)} placeholder="Not shown" hint="Used in the FAQ." error={e.live_within_days} />
        <Field name="whatsapp" label="WhatsApp number" type="tel" defaultValue={prices.whatsapp ? `+${prices.whatsapp}` : ""} placeholder="0803 123 4567" hint="Sales: a 'Chat on WhatsApp' button on the website." error={e.whatsapp} />
      </div>
      <Field name="assistant_whatsapp" label="Parents' WhatsApp number (TapIn assistant)" type="tel" defaultValue={prices.assistant_whatsapp ? `+${prices.assistant_whatsapp}` : ""}
        placeholder="0916 708 0638" hint="The number connected to Meta. Parents see it with a QR code on their page and on the consent form." error={e.assistant_whatsapp} className="sm:max-w-md" />
      <p className="text-xs text-muted-foreground">Plans and prices on the website come from the <a href="/platform/pricing" className="text-brand hover:underline">Pricing</a> page. Your phone and email below also appear in the website footer.</p>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save website details"}</Button>
    </form>
  );
}

/** What parents pay on top of an online payment, so the full amount reaches the wallet or bill after Flutterwave's cut. */
export function PaymentFeeForm({ rule }: { rule: FeeRule }) {
  const [state, action, pending] = useActionState(savePaymentFee, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const example = (kobo: number) => `${formatKobo(kobo)} → parent pays ${formatKobo(kobo + paymentFeeKobo(kobo, rule))}`;
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field name="fee_pct" label="Flutterwave's rate (%)" inputMode="decimal" defaultValue={String(rule.bps / 100)} hint="Their % including VAT on the fee. 0 turns the fee off." error={e.fee_pct} required />
        <Field name="fee_cap" label="Flutterwave's cap (₦)" inputMode="decimal" defaultValue={rule.capKobo ? String(rule.capKobo / 100) : ""} placeholder="No cap" hint="The most they take on one payment." error={e.fee_cap} />
      </div>
      {rule.bps > 0 && <p className="text-xs text-muted-foreground">Now: {example(100_000)} · {example(5_000_000)} · {example(50_000_000)}</p>}
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save payment fee"}</Button>
    </form>
  );
}
