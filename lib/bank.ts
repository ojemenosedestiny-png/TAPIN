/**
 * Bank accounts for payouts. The account number is encrypted here with BANK_DATA_KEY (AES-256-GCM) before it
 * goes into the database; only its last four digits are ever stored in the clear, shown or logged.
 * Server-only (uses node:crypto).
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Nigerian banks (CBN / NIBSS codes). Flutterwave's codes may differ; mapped when automatic transfers are switched on. */
export const BANKS: { code: string; name: string }[] = [
  { code: "044", name: "Access Bank" },
  { code: "023", name: "Citibank" },
  { code: "050", name: "Ecobank" },
  { code: "070", name: "Fidelity Bank" },
  { code: "011", name: "First Bank" },
  { code: "214", name: "FCMB" },
  { code: "00103", name: "Globus Bank" },
  { code: "058", name: "GTBank" },
  { code: "030", name: "Heritage Bank" },
  { code: "301", name: "Jaiz Bank" },
  { code: "082", name: "Keystone Bank" },
  { code: "50211", name: "Kuda" },
  { code: "303", name: "Lotus Bank" },
  { code: "50515", name: "Moniepoint" },
  { code: "999992", name: "OPay" },
  { code: "999991", name: "PalmPay" },
  { code: "104", name: "Parallex Bank" },
  { code: "076", name: "Polaris Bank" },
  { code: "105", name: "PremiumTrust Bank" },
  { code: "101", name: "Providus Bank" },
  { code: "221", name: "Stanbic IBTC" },
  { code: "068", name: "Standard Chartered" },
  { code: "232", name: "Sterling Bank" },
  { code: "100", name: "SunTrust Bank" },
  { code: "302", name: "TAJ Bank" },
  { code: "102", name: "Titan Trust Bank" },
  { code: "032", name: "Union Bank" },
  { code: "033", name: "UBA" },
  { code: "215", name: "Unity Bank" },
  { code: "035", name: "Wema Bank" },
  { code: "057", name: "Zenith Bank" },
];

export function bankName(code: string): string | null {
  return BANKS.find((b) => b.code === code)?.name ?? null;
}

/** A NUBAN account number: exactly 10 digits (spaces and dashes allowed when typed). */
export function parseAccountNumber(input: string): string | null {
  const digits = input.replace(/[\s-]/g, "");
  return /^\d{10}$/.test(digits) ? digits : null;
}

export const last4 = (accountNumber: string) => accountNumber.slice(-4);
export const maskAccount = (last: string) => `****${last}`;

function key(env: Record<string, string | undefined> = process.env): Buffer | null {
  const raw = env.BANK_DATA_KEY?.trim();
  if (!raw) return null;
  const k = Buffer.from(raw, "base64");
  return k.length === 32 ? k : null;
}

/** True when the server can store bank accounts (BANK_DATA_KEY is a base64 32-byte key). */
export function bankStorageReady(env: Record<string, string | undefined> = process.env): boolean {
  return key(env) !== null;
}

/** "v1:" + base64(iv 12 | tag 16 | ciphertext). */
export function encryptAccount(accountNumber: string, env: Record<string, string | undefined> = process.env): string {
  const k = key(env);
  if (!k) throw new Error("BANK_DATA_KEY is not set");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([c.update(accountNumber, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}

export function decryptAccount(enc: string, env: Record<string, string | undefined> = process.env): string {
  const k = key(env);
  if (!k) throw new Error("BANK_DATA_KEY is not set");
  if (!enc.startsWith("v1:")) throw new Error("unknown bank data format");
  const raw = Buffer.from(enc.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", k, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
