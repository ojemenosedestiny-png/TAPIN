/** What a pickup QR code says. No server code here: the check-in tablet reads them too. */

/** "123456" from "123 456", "123-456" etc.; null unless exactly 6 digits. */
export function normalisePickupCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** What a pickup QR code holds: a person's pass, or a one-day code. */
export const QR_PASS_PREFIX = "TAPIN-P:";
export const QR_CODE_PREFIX = "TAPIN-C:";

export function parsePickupQr(text: unknown): { kind: "pass"; token: string } | { kind: "code"; code: string } | null {
  if (typeof text !== "string") return null;
  const t = text.trim();
  // A church pass's own page (/pass/…): the welcome desk shows its address as a QR code too.
  const page = /^https?:\/\/[^/\s]+\/pass\/([A-Za-z0-9_-]{30,64})$/.exec(t);
  if (page) return { kind: "pass", token: page[1]! };
  if (t.startsWith(QR_PASS_PREFIX)) {
    const token = t.slice(QR_PASS_PREFIX.length);
    return /^[A-Za-z0-9_-]{30,64}$/.test(token) ? { kind: "pass", token } : null;
  }
  if (t.startsWith(QR_CODE_PREFIX)) {
    const code = normalisePickupCode(t.slice(QR_CODE_PREFIX.length));
    return code ? { kind: "code", code } : null;
  }
  return null;
}

/** hashQrToken (lib/pickup.ts) worked out in the browser, so a tablet knows a pass with no internet. */
export async function passHash(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`qr:${token}`));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
