/**
 * Flutterwave (v3 Standard checkout), through its REST API (no library). Server only. The one payment provider:
 * school subscriptions (pricing), and parents' wallet top-ups, school fees, admission fees and TapIn invoices.
 * Env:
 *   FLW_SECRET_KEY   secret key (FLWSECK-… live, or FLWSECK_TEST-… for test mode). Without it, online payment is off:
 *                    orders are saved for an invoice, and fees and invoices are paid at the office or by transfer.
 *   FLW_SECRET_HASH  the "secret hash" you set in Flutterwave → Settings → Webhooks; Flutterwave sends it back in
 *                    the verif-hash header so we know a webhook is genuine.
 * TapIn never trusts the browser or the webhook alone: it asks Flutterwave for the status and checks the amount,
 * the currency and the reference. Only what's needed is kept (status, amount, currency, Flutterwave's id): never card
 * or bank details.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { PayMethod } from "@/lib/pricing";

const API = "https://api.flutterwave.com/v3";

export function flutterwaveKey(): string | null {
  return process.env.FLW_SECRET_KEY?.trim() || null;
}

/** Our payment reference (Flutterwave's tx_ref): readable prefix + random part. */
export function newReference(prefix: "SCH" | "PAR"): string {
  return `TAPIN-${prefix}-${randomBytes(6).toString("hex").toUpperCase()}`;
}

/** TAPIN-INV-1A2B3C4D5E6F */
export function newInvoiceReference(): string {
  return `TAPIN-INV-${randomBytes(6).toString("hex").toUpperCase()}`;
}

const OPTIONS: Record<PayMethod, string> = { card: "card", transfer: "banktransfer", ussd: "ussd" };
const ALL_OPTIONS = "card,banktransfer,ussd";

/** Minutes a checkout stays open: well inside the 6 hours after which TapIn gives up on an unpaid link. */
export const CHECKOUT_MINUTES = 30;

export type InitResult = { ok: true; url: string } | { ok: false; error: string };

/** Starts a payment and returns Flutterwave's checkout page to send the payer to. Amount in naira. */
export async function initializePayment(opts: {
  key: string; email: string; phone?: string; name?: string; amount: number; reference: string;
  /** One way to pay; left out, card, bank transfer and USSD are all offered. */
  method?: PayMethod;
  redirectUrl: string; meta: Record<string, string | number>;
  description?: string; sessionMinutes?: number;
}, fetchImpl: typeof fetch = fetch): Promise<InitResult> {
  try {
    const res = await fetchImpl(`${API}/payments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${opts.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        tx_ref: opts.reference,
        amount: Math.round(opts.amount * 100) / 100,
        currency: "NGN",
        redirect_url: opts.redirectUrl,
        payment_options: opts.method ? OPTIONS[opts.method] : ALL_OPTIONS,
        customer: { email: opts.email, ...(opts.phone ? { phone_number: opts.phone } : {}), ...(opts.name ? { name: opts.name } : {}) },
        customizations: { title: "TapIn", ...(opts.description ? { description: opts.description.slice(0, 100) } : {}) },
        ...(opts.sessionMinutes ? { session_duration: opts.sessionMinutes } : {}),
        meta: opts.meta,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { status?: string; message?: string; data?: { link?: string } };
    if (res.ok && body.status === "success" && body.data?.link?.startsWith("https://")) return { ok: true, url: body.data.link };
    return { ok: false, error: body.message ?? `Flutterwave ${res.status}` };
  } catch {
    return { ok: false, error: "Couldn't reach the payment provider." };
  }
}

type Txn = { id?: number | string; status?: string; amount?: number | string; currency?: string; tx_ref?: string };

/**
 * What Flutterwave knows about a reference: its successful payment if there is one, else the latest attempt;
 * "none" if nobody has paid yet; null if Flutterwave can't be asked. A payer can retry a failed card on the same
 * checkout, so every attempt on the reference is looked at, not only the latest.
 */
async function lookup(key: string, reference: string, fetchImpl: typeof fetch): Promise<Txn | "none" | null> {
  const get = (path: string) => fetchImpl(`${API}${path}`, { headers: { Authorization: `Bearer ${key}` }, cache: "no-store", signal: AbortSignal.timeout(15_000) });
  try {
    const res = await get(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`);
    const body = (await res.json().catch(() => ({}))) as { status?: string; message?: string; data?: Txn };
    if (res.ok && body.status === "success" && body.data) {
      if (body.data.status === "successful") return body.data;
      // The latest attempt didn't go through: an earlier or later one on the same checkout may have.
      const all = await get(`/transactions?tx_ref=${encodeURIComponent(reference)}&status=successful`);
      const list = (await all.json().catch(() => ({}))) as { status?: string; data?: Txn[] };
      const paid = all.ok && list.status === "success" && Array.isArray(list.data) ? list.data.find((t) => t.tx_ref === reference && t.status === "successful") : undefined;
      return paid ?? body.data;
    }
    if (/no transaction/i.test(body.message ?? "")) return "none";
    return null;
  } catch {
    return null;
  }
}

export type Verified = { paid: boolean; amount: number; reference: string } | null;

/** Asks Flutterwave whether a reference was paid, in naira, and for how much. Never trust the redirect alone. */
export async function verifyPayment(key: string, reference: string, fetchImpl: typeof fetch = fetch): Promise<Verified> {
  const t = await lookup(key, reference, fetchImpl);
  if (!t || t === "none") return null;
  return { paid: t.status === "successful" && t.currency === "NGN" && t.tx_ref === reference, amount: Number(t.amount ?? 0), reference: t.tx_ref ?? reference };
}

/** Flutterwave puts the secret hash you chose in the verif-hash header of every webhook. */
export function validWebhookHash(secretHash: string | null | undefined, header: string | null): boolean {
  if (!secretHash || !header) return false;
  const a = Buffer.from(secretHash);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ------------------------------------------------------------------ parents' payments (top-ups, fees, admissions, invoices)

export type CheckoutConfig = { key: string };

export function checkoutConfig(env: Record<string, string | undefined> = process.env): CheckoutConfig | null {
  const key = env.FLW_SECRET_KEY?.trim();
  return key ? { key } : null;
}

export type CheckoutResult = { ok: true; url: string; orderNo: string | null } | { ok: false; error: string };

/** TapIn's own inbox: Flutterwave's receipts for payers without an email land here. */
export const PAYMENTS_EMAIL = "tapinsafeapp@gmail.com";

/** Flutterwave needs an email; a payer without one is sent as TapIn's inbox. */
export function payerEmail(email: string | null | undefined): string {
  const e = email?.trim();
  return e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : PAYMENTS_EMAIL;
}

/** Starts a checkout (card, bank transfer or USSD) that closes after 30 minutes, and returns its page. */
export async function createCheckout(cfg: CheckoutConfig, o: {
  reference: string; amountNaira: number; returnUrl: string; description: string;
  user: { id: string; name: string; email?: string | null; phone?: string | null };
}, fetchImpl: typeof fetch = fetch): Promise<CheckoutResult> {
  const r = await initializePayment({
    key: cfg.key, email: payerEmail(o.user.email), phone: o.user.phone ?? undefined, name: o.user.name.slice(0, 60),
    amount: o.amountNaira, reference: o.reference, redirectUrl: o.returnUrl, description: o.description,
    sessionMinutes: CHECKOUT_MINUTES, meta: { payer: o.user.id },
  }, fetchImpl);
  return r.ok ? { ok: true, url: r.url, orderNo: null } : { ok: false, error: `Flutterwave: ${r.error}`.slice(0, 200) };
}

/**
 * How a payment stands. Only SUCCESS is final: a failed or abandoned attempt stays PENDING, because the payer can
 * still retry on the same checkout until it closes; TapIn gives up on the link hours after that.
 */
export type CheckoutStatus = { status: "PENDING" | "SUCCESS"; flutterwave: string; amountNaira: number; currency: string; reference: string; orderNo: string | null } | null;

/** Asks Flutterwave how a payment stands; null if it can't be asked. */
export async function queryCheckout(cfg: CheckoutConfig, reference: string, fetchImpl: typeof fetch = fetch): Promise<CheckoutStatus> {
  const t = await lookup(cfg.key, reference, fetchImpl);
  if (!t) return null;
  if (t === "none") return { status: "PENDING", flutterwave: "not_started", amountNaira: 0, currency: "", reference, orderNo: null };
  return {
    status: t.status === "successful" ? "SUCCESS" : "PENDING", flutterwave: String(t.status ?? "unknown").slice(0, 30),
    amountNaira: Number(t.amount ?? 0), currency: t.currency ?? "", reference: t.tx_ref ?? reference, orderNo: t.id != null ? String(t.id) : null,
  };
}

/** Paid in full, in naira, for this reference? */
export function checkoutPaid(s: CheckoutStatus, reference: string, expectedNaira: number): boolean {
  return !!s && s.status === "SUCCESS" && s.currency === "NGN" && s.reference === reference && Math.abs(s.amountNaira - expectedNaira) < 0.01;
}
