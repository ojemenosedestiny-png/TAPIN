/** What TapIn's own team types about a school: its address and look, logo and first login. */
import { z } from "zod";
import { isColour } from "@/lib/brand";
import { normaliseNgPhone } from "@/lib/phone";
import { isSlug } from "@/lib/school-site";
import { emailSchema } from "@/lib/validation";

const text = (max: number) => z.string().trim().max(max, `At most ${max} characters.`).default("").transform((v) => v || null);
const colour = z.string().trim().toLowerCase().default("").refine((v) => v === "" || isColour(v), "Use a colour code such as #0f766e.").transform((v) => v || null);
const phone = z.string().trim().default("").refine((v) => v === "" || normaliseNgPhone(v) !== null, "Enter a Nigerian number, e.g. 0803 123 4567.").transform((v) => normaliseNgPhone(v));

export const brandingSchema = z.object({
  slug: z.string().trim().toLowerCase().default("").refine((v) => v === "" || isSlug(v), "3 to 32 small letters, numbers or dashes. Some words, such as www and login, are TapIn's own.").transform((v) => v || null),
  motto: text(120),
  primary_color: colour,
  accent_color: colour,
  address: text(200),
  phone,
  email: z.union([z.literal("").transform(() => null), emailSchema]).default(null),
});

/** Someone who gets a set-password link. The WhatsApp number only fills in the message; TapIn sends nothing by itself. */
export const personSchema = z.object({ name: z.string().trim().min(2, "Enter their full name.").max(120), email: emailSchema, phone });

export const LOGO_MAX_BYTES = 200 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The logo as the browser prepared it (a small PNG), or null when it isn't one. */
export function logoBytes(dataUrl: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof dataUrl !== "string" || dataUrl.length > LOGO_MAX_BYTES * 1.4) return null;
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m) return null;
  const bytes = Uint8Array.from(Buffer.from(m[1]!, "base64"));
  return bytes.length <= LOGO_MAX_BYTES && PNG.every((b, i) => bytes[i] === b) ? bytes : null;
}

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "none" : String(v));
/** What an edit changed, for the history: { motto: "none → Light and Truth" }. Empty when nothing did. */
export function changedFields(before: Record<string, unknown>, after: Record<string, unknown>, names: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(names).filter(([k]) => k in after && show(before[k]) !== show(after[k])).map(([k, name]) => [name, `${show(before[k])} → ${show(after[k])}`]));
}
