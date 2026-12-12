"use client";

import { useActionState, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField, useActionFeedback } from "@/components/forms/field";
import { CATEGORIES, CATEGORY_LABEL } from "@/lib/pos";
import { saveProduct, saveVendor, toggleProduct } from "./actions";

export type VendorRow = { id: string; name: string; kind: string; contact_phone: string | null; status: string };
export type ProductRow = { id: string; vendor_id: string; name: string; price_kobo: number; category: string; active: boolean };

const KINDS: Record<string, string> = { tuck_shop: "Tuck shop", canteen: "Canteen", bookshop: "Bookshop", other: "Other" };
export const kindLabel = (k: string) => KINDS[k] ?? "Shop";

export function VendorDialog({ existing }: { existing?: VendorRow }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(saveVendor, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {existing
          ? <Button variant="ghost" size="sm" aria-label={`Edit ${existing.name}`}><Pencil className="size-4" /> Edit</Button>
          : <Button><Plus className="size-4" /> Add shop</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{existing ? `Edit ${existing.name}` : "Add a shop"}</DialogTitle>
            <DialogDescription>A tuck shop, canteen or bookshop that children pay with their card. Each one gets its own till.</DialogDescription>
          </DialogHeader>
          {existing && <input type="hidden" name="id" value={existing.id} />}
          <FormError state={state} />
          <Field name="name" label="Name" placeholder="Tuck shop" defaultValue={existing?.name} error={e.name} required autoFocus />
          <SelectField name="kind" label="Type" defaultValue={existing?.kind ?? "tuck_shop"} error={e.kind}>
            {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </SelectField>
          <Field name="contact_phone" label="Vendor's phone (optional)" type="tel" inputMode="tel" placeholder="0803 123 4567"
            defaultValue={existing?.contact_phone ?? ""} error={e.contact_phone} />
          <SelectField name="status" label="Status" defaultValue={existing?.status ?? "active"} error={e.status}>
            <option value="active">Open: the till can sell</option>
            <option value="inactive">Closed: the till can&apos;t sell</option>
          </SelectField>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save shop"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ProductDialog({ vendorId, existing }: { vendorId: string; existing?: ProductRow }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(saveProduct, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {existing
          ? <Button variant="ghost" size="sm" aria-label={`Edit ${existing.name}`}><Pencil className="size-4" /> Edit</Button>
          : <Button variant="outline" size="sm"><Plus className="size-4" /> Add item</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={action} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{existing ? `Edit ${existing.name}` : "Add an item"}</DialogTitle>
            <DialogDescription>It appears as a button on the till. Parents can block a whole category, e.g. fizzy drinks.</DialogDescription>
          </DialogHeader>
          {existing && <input type="hidden" name="id" value={existing.id} />}
          <input type="hidden" name="vendor_id" value={vendorId} />
          <FormError state={state} />
          <Field name="name" label="Item" placeholder="Meat pie" defaultValue={existing?.name} error={e.name} required autoFocus />
          <Field name="price" label="Price (₦)" type="number" inputMode="decimal" min={1} step="0.01" placeholder="300"
            defaultValue={existing ? existing.price_kobo / 100 : undefined} error={e.price} required />
          <SelectField name="category" label="Category" defaultValue={existing?.category ?? "snacks"} error={e.category}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </SelectField>
          <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save item"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Take an item off the till, or put it back, in one click. */
export function ProductToggle({ product }: { product: ProductRow }) {
  const [state, action, pending] = useActionState(toggleProduct, {});
  useActionFeedback(state);
  return (
    <form action={action} className="flex items-center gap-2">
      {state.errors?._form && <span role="alert" className="text-xs text-red-700">{state.errors._form}</span>}
      <input type="hidden" name="id" value={product.id} />
      <input type="hidden" name="active" value={product.active ? "false" : "true"} />
      <Button type="submit" variant="ghost" size="sm" disabled={pending}>{product.active ? "Take off till" : "Put back"}</Button>
    </form>
  );
}
