"use client";

import { useActionState, useEffect, useRef } from "react";
import { toast } from "sonner";
import { Snowflake } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatKobo } from "@/lib/money";
import { CATEGORIES, CATEGORY_LABEL } from "@/lib/pos";
import { saveSpendingRules, setCardFrozen, type WalletControlsState } from "@/app/parent/wallet-actions";

export type ParentWallet = {
  studentId: string;
  first: string;
  balanceKobo: number;
  frozen: boolean;
  schoolDailyKobo: number;
  rules: { dailyKobo: number | null; lowKobo: number | null; categories: string[]; products: string[]; alerts: "each" | "daily" | "off" };
  products: { id: string; name: string; price_kobo: number; vendor: string }[];
  purchases: { id: string; when: string; items: string; totalKobo: number; status: "approved" | "unpaid"; vendor: string }[];
};

function useToast(state: WalletControlsState) {
  const seen = useRef(state);
  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state.ok) toast.success(state.ok);
    else if (state.error) toast.error(state.error);
  }, [state]);
}

const naira = (kobo: number | null) => (kobo === null ? "" : String(kobo / 100));

export function WalletCard({ w }: { w: ParentWallet }) {
  const [state, action, pending] = useActionState(saveSpendingRules, {});
  const [fState, fAction, fPending] = useActionState(setCardFrozen, {});
  useToast(state);
  useToast(fState);
  const e = state.errors ?? {};
  const id = (k: string) => `${k}-${w.studentId}`;

  return (
    <div className="mt-5 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">Tuck shop wallet</p>
          <p className="mt-1 font-heading text-2xl font-semibold tabular-nums text-ink">{formatKobo(w.balanceKobo)}</p>
          <p className="text-xs text-muted-foreground">Reply 9 to TapIn on WhatsApp to top up.</p>
        </div>
        <form action={fAction}>
          <input type="hidden" name="student_id" value={w.studentId} />
          <input type="hidden" name="freeze" value={w.frozen ? "false" : "true"} />
          {w.frozen && <p className="mb-2 flex items-center gap-1 text-sm font-medium text-sky-800"><Snowflake className="size-4" aria-hidden /> Card frozen</p>}
          <Button type="submit" variant="outline" size="sm" disabled={fPending}>{w.frozen ? "Unfreeze card" : "Freeze card"}</Button>
        </form>
      </div>

      {w.purchases.length > 0 && (
        <ul className="mt-4 divide-y divide-border text-sm">
          {w.purchases.map((p) => (
            <li key={p.id} className="flex items-start justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block text-ink">{p.items}</span>
                <span className="text-xs text-muted-foreground">{p.when} · {p.vendor}{p.status === "unpaid" ? " · unpaid (sold offline)" : ""}</span>
              </span>
              <span className="shrink-0 tabular-nums text-ink">{formatKobo(p.totalKobo)}</span>
            </li>
          ))}
        </ul>
      )}

      <details className="mt-4 group">
        <summary className="cursor-pointer text-sm font-medium text-brand">Spending controls for {w.first}</summary>
        <form action={action} className="mt-4 space-y-4" noValidate>
          <input type="hidden" name="student_id" value={w.studentId} />
          {e._form && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{e._form}</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor={id("daily")} className="text-sm font-medium text-ink">Daily limit (₦)</label>
              <input id={id("daily")} name="daily_limit" inputMode="decimal" defaultValue={naira(w.rules.dailyKobo)} placeholder={`School default: ${formatKobo(w.schoolDailyKobo)}`}
                aria-invalid={!!e.daily_limit} className="mt-1.5 h-11 w-full rounded-lg border border-input px-3 text-sm" />
              {e.daily_limit && <p className="mt-1 text-sm text-red-700">{e.daily_limit}</p>}
            </div>
            <div>
              <label htmlFor={id("low")} className="text-sm font-medium text-ink">Tell me when the balance drops below (₦)</label>
              <input id={id("low")} name="low_balance" inputMode="decimal" defaultValue={naira(w.rules.lowKobo)} placeholder="No alert"
                aria-invalid={!!e.low_balance} className="mt-1.5 h-11 w-full rounded-lg border border-input px-3 text-sm" />
              {e.low_balance && <p className="mt-1 text-sm text-red-700">{e.low_balance}</p>}
            </div>
          </div>

          <fieldset>
            <legend className="text-sm font-medium text-ink">Don&apos;t let {w.first} buy</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <label key={c} className="flex items-center gap-2 rounded-full border border-border px-3 py-1.5 text-sm has-[:checked]:border-red-300 has-[:checked]:bg-red-50">
                  <input type="checkbox" name="blocked_categories" value={c} defaultChecked={w.rules.categories.includes(c)} /> {CATEGORY_LABEL[c]}
                </label>
              ))}
            </div>
            {w.products.length > 0 && (
              <details className="mt-3">
                <summary className="cursor-pointer text-sm text-muted-foreground">Block single items</summary>
                <div className="mt-2 grid max-h-64 gap-1 overflow-y-auto sm:grid-cols-2">
                  {w.products.map((p) => (
                    <label key={p.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="blocked_products" value={p.id} defaultChecked={w.rules.products.includes(p.id)} />
                      <span className="truncate">{p.name} <span className="text-muted-foreground">{formatKobo(p.price_kobo)} · {p.vendor}</span></span>
                    </label>
                  ))}
                </div>
              </details>
            )}
          </fieldset>

          <div>
            <label htmlFor={id("alerts")} className="text-sm font-medium text-ink">Purchase alerts</label>
            <select id={id("alerts")} name="purchase_alerts" defaultValue={w.rules.alerts === "off" ? "off" : "each"} className="mt-1.5 h-11 w-full rounded-lg border border-input bg-card px-3 text-sm">
              <option value="each">A message for every purchase</option>
              <option value="off">No purchase messages (low-balance alerts still come)</option>
            </select>
          </div>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save controls"}</Button>
        </form>
      </details>
    </div>
  );
}
