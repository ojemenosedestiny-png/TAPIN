/** Money helpers. Amounts are whole kobo (integers); naira only appear when shown to people. */
export type LedgerLine = { wallet_id: string; direction: "debit" | "credit"; amount_kobo: number };

/** Throws unless n is a positive whole number of kobo that fits safely in JS. */
export function assertKobo(n: number): void {
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error("amount must be a positive whole number of kobo");
}

/** Naira typed by a person ("1,500", "1500.50") → kobo, or null if it isn't a sensible amount. */
export function parseNairaToKobo(input: string): number | null {
  const s = input.replace(/[₦,\s]/g, "").replace(/^n(gn)?/i, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const kobo = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(kobo) && kobo > 0 ? kobo : null;
}

/** Kobo → "₦1,500" (or "₦1,500.50" when there are kobo). */
export function formatKobo(kobo: number): string {
  const neg = kobo < 0;
  const abs = Math.abs(kobo);
  const whole = Math.floor(abs / 100).toLocaleString("en-NG");
  const frac = abs % 100;
  return `${neg ? "-" : ""}₦${whole}${frac ? `.${String(frac).padStart(2, "0")}` : ""}`;
}

/** A simple two-line movement: from one wallet to another. */
export function transfer(from: string, to: string, amountKobo: number): LedgerLine[] {
  assertKobo(amountKobo);
  return [
    { wallet_id: from, direction: "debit", amount_kobo: amountKobo },
    { wallet_id: to, direction: "credit", amount_kobo: amountKobo },
  ];
}
