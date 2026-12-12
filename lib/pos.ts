/**
 * The tuck-shop till: pure helpers, unit tested. lib/pos-server.ts does the work; the decision itself is the
 * database function pos_sale (one locked call: card, freeze, blocked items, daily limit, balance).
 */
import { formatKobo } from "@/lib/money";

export const CATEGORIES = ["meals", "snacks", "drinks", "fizzy_drinks", "sweets", "stationery", "other"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  meals: "Meals", snacks: "Snacks", drinks: "Drinks", fizzy_drinks: "Fizzy drinks", sweets: "Sweets", stationery: "Stationery", other: "Other",
};
export function isCategory(v: unknown): v is Category {
  return typeof v === "string" && (CATEGORIES as readonly string[]).includes(v);
}

export type DeclineReason =
  | "unknown_card" | "card_blocked" | "card_frozen" | "wallet_closed" | "item_blocked" | "daily_limit"
  | "insufficient_funds" | "vendor_inactive" | "wallet_frozen" | "wallet_not_found";

export type SaleResult = {
  ok: boolean;
  status: "approved" | "declined" | "unpaid";
  reason: DeclineReason | null;
  sale_id: string;
  total_kobo: number;
  balance_kobo: number | null;
  blocked_item: string | null;
  daily_left_kobo?: number | null;
  low_balance_crossed?: boolean;
  purchase_alerts?: "each" | "daily" | "off";
  duplicate: boolean;
  student?: { id: string; first_name: string; last_name: string; photo_url: string | null } | null;
};

/** What the vendor sees on a decline: short, says what to do, never shows the child's balance. */
export function declineText(r: Pick<SaleResult, "reason" | "blocked_item" | "daily_left_kobo">, first?: string | null): string {
  const who = first ?? "This child";
  switch (r.reason) {
    case "unknown_card": return "Card not recognised. Ask the child to try again or see the office.";
    case "card_blocked": return "This card is blocked. Please send the child to the office.";
    case "card_frozen":
    case "wallet_frozen": return `${who}'s card is frozen by a parent. No sale.`;
    case "wallet_closed": return `${who}'s wallet is closed. Please see the office.`;
    case "item_blocked": return `${who}'s parent has blocked ${r.blocked_item ?? "an item"}. Remove it and try again.`;
    case "daily_limit": return r.daily_left_kobo ? `Over ${who}'s daily limit. ${formatKobo(r.daily_left_kobo)} left today.` : `${who} has reached today's spending limit.`;
    case "insufficient_funds": return `Not enough money in ${who}'s wallet.`;
    case "vendor_inactive": return "This till's shop is switched off. Please ask the school admin.";
    case "wallet_not_found": return "Wallet not found. Please see the office.";
    default: return "Declined.";
  }
}

/** "2 × Meat pie, Coke" */
export function itemsText(items: { name: string; qty: number }[]): string {
  return items.map((i) => (i.qty > 1 ? `${i.qty} × ${i.name}` : i.name)).join(", ");
}

/** Parent's purchase alert ({{1}} child, {{2}} items, {{3}} total, {{4}} new balance). */
export function purchaseText(o: { child: string; items: string; totalKobo: number; balanceKobo: number; vendor: string }): string {
  return `${o.child} bought ${o.items} at ${o.vendor} (${formatKobo(o.totalKobo)}). Wallet balance: ${formatKobo(o.balanceKobo)}.`;
}

/** Low-balance alert ({{1}} child, {{2}} balance). */
export function lowBalanceText(o: { child: string; balanceKobo: number }): string {
  return `${o.child}'s TapIn wallet is down to ${formatKobo(o.balanceKobo)}. Reply 9 to top up.`;
}

/** A till's sale id from the device: 8-64 letters, digits, - or _. */
export function isClientId(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(v);
}

/** The basket a till sends: 1-30 lines of { product_id, qty 1-20 }, the same product at most once. */
export function parseBasket(v: unknown): { product_id: string; qty: number }[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > 30) return null;
  const seen = new Set<string>();
  const out: { product_id: string; qty: number }[] = [];
  for (const x of v) {
    const id = (x as { product_id?: unknown })?.product_id;
    const qty = (x as { qty?: unknown })?.qty;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id) || seen.has(id)) return null;
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > 20) return null;
    seen.add(id);
    out.push({ product_id: id, qty });
  }
  return out;
}
