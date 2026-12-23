/**
 * Admissions (step 8, part F): the rules and the words. Pure: no database, safe in the browser and in tests.
 * The server side is lib/admissions-server.ts.
 */
import { z } from "zod";
import { normaliseNgPhone } from "@/lib/phone";
import { formatKobo, parseNairaToKobo } from "@/lib/money";

export type AdmissionStatus = "unpaid" | "new" | "test" | "accepted" | "declined";
export const STATUS_LABEL: Record<AdmissionStatus, string> = {
  unpaid: "Form fee not paid", new: "New", test: "Test or interview", accepted: "Accepted", declined: "Declined",
};
export type TestKind = "test" | "interview";
export const TEST_LABEL: Record<TestKind, string> = { test: "entrance test", interview: "interview" };

export const APPLICATION_CODE = /^[0-9a-f]{16}$/;
export const ADM_PAY_REF = /^TAPIN-ADM-[0-9A-F]{12}$/;
/** A link nobody paid is given up after 6 hours (OPay's checkout has long closed by then). */
export const ADM_PAYMENT_EXPIRE_MS = 6 * 60 * 60_000;
/** Unpaid applications are deleted after 7 days; a declined family's documents after 6 months. */
export const UNPAID_KEEP_DAYS = 7;
export const DECLINED_DOCS_KEEP_DAYS = 183;
export const MAX_DOCUMENTS = 8;
/** One upload carries one file; the hosting limit is 4.5 MB per request. */
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const DOCUMENT_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export const MAX_FORM_FEE_KOBO = 10_000_000; // ₦100,000

export const admissionLedgerReference = (reference: string) => `adm:${reference}`;

/** The next admission number from the school's pattern, as the database will make it (lpad to 4). */
export function admissionNumber(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(4, "0")}`.toUpperCase();
}

export function documentExt(type: string): string | null {
  return type === "image/jpeg" ? "jpg" : type === "image/png" ? "png" : type === "image/webp" ? "webp" : type === "application/pdf" ? "pdf" : null;
}
/** The first bytes of a file must match what it says it is. */
export function documentLooksRight(type: string, head: Uint8Array): boolean {
  const b = (...xs: number[]) => xs.every((x, i) => head[i] === x);
  if (type === "image/jpeg") return b(0xff, 0xd8, 0xff);
  if (type === "image/png") return b(0x89, 0x50, 0x4e, 0x47);
  if (type === "image/webp") return b(0x52, 0x49, 0x46, 0x46) && head[8] === 0x57 && head[9] === 0x45;
  if (type === "application/pdf") return b(0x25, 0x50, 0x44, 0x46);
  return false;
}
export const safeFileName = (name: string, ext: string) => name.replace(/[^\w.\- ]+/g, "").trim().slice(0, 120) || `document.${ext}`;

// ------------------------------------------------------------------ forms

const text = (min: number, max: number, msg = "Required.") => z.string().trim().min(min, msg).max(max, `At most ${max} characters.`);
const optText = (max: number) => z.string().trim().max(max, `At most ${max} characters.`).optional().transform((v) => v || null);
const uuid = z.string().uuid();

/** Today's date in Lagos, YYYY-MM-DD (for the date of birth check). */
const todayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());

/** The public application form. */
export const applicationSchema = z.object({
  class_id: uuid.or(z.literal("")).refine((v) => v !== "", "Choose a class."),
  child_first: text(1, 60), child_last: text(1, 60), child_other: optText(60),
  date_of_birth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date of birth.")
    .refine((v) => v >= "1990-01-01" && v <= todayIso(), "Check the date of birth."),
  gender: z.enum(["female", "male"], { message: "Choose one." }),
  previous_school: optText(120),
  health_note: optText(500),
  parent_name: text(2, 120, "Enter your name."),
  parent_phone: z.string().trim().transform((v, ctx) => {
    const p = normaliseNgPhone(v);
    if (!p) { ctx.addIssue({ code: "custom", message: "Enter a Nigerian mobile number, for example 0803 123 4567." }); return z.NEVER; }
    return p;
  }),
  parent_email: z.string().trim().toLowerCase().max(254).optional()
    .transform((v) => v || null).refine((v) => v === null || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "Check the email address."),
  relationship: optText(40),
  address: optText(300),
  consent: z.literal("on", { message: "Please tick to agree." }),
});
export type ApplicationInput = z.infer<typeof applicationSchema>;

export const settingsSchema = z.object({
  open: z.boolean(),
  form_fee: z.string().trim().transform((v, ctx) => {
    if (v === "" || v === "0") return 0;
    const k = parseNairaToKobo(v);
    if (k === null || k > MAX_FORM_FEE_KOBO) { ctx.addIssue({ code: "custom", message: "Enter an amount in naira, up to ₦100,000 (0 for free)." }); return z.NEVER; }
    return k;
  }),
  intro: optText(600),
  class_ids: z.array(uuid).max(100),
  documents: z.array(z.string().trim().min(1).max(60)).max(MAX_DOCUMENTS, `At most ${MAX_DOCUMENTS} documents.`),
  number_prefix: z.string().trim().max(20, "At most 20 characters.").regex(/^[A-Za-z0-9/\-. ]*$/, "Letters, numbers and / - . only."),
  next_number: z.coerce.number().int("A whole number.").min(1, "From 1.").max(999999),
});
export type SettingsInput = z.infer<typeof settingsSchema>;

export const scheduleSchema = z.object({
  kind: z.enum(["test", "interview"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date."),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a time."),
  place: text(1, 120, "Where should they come?"),
  note: optText(300),
});

export const acceptSchema = z.object({
  class_id: uuid,
  admission_no: z.string().trim().max(40, "At most 40 characters.").optional().transform((v) => v || null),
  term_id: uuid.or(z.literal("")).optional().transform((v) => v || null),
  note: optText(300),
});

export const declineSchema = z.object({ note: optText(300) });

// ------------------------------------------------------------------ words

export const childName = (a: { child_first: string; child_last: string }) => `${a.child_first} ${a.child_last}`;

/** Lagos date and time for a message: "Saturday 16 January at 9:00 AM". */
export function testWhen(iso: string, tz = "Africa/Lagos"): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: tz });
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });
  return `${day} at ${time}`;
}

export function receivedMessage(o: { school: string; child: string; className: string; feeKobo: number; link: string }): string {
  const fee = o.feeKobo > 0 ? `, and the form fee of ${formatKobo(o.feeKobo)}` : "";
  return `${o.school}: we have received ${o.child}'s application for ${o.className}${fee}. We will let you know the next step on WhatsApp. Follow the application here: ${o.link}`;
}
export const receivedVars = (o: { school: string; child: string; className: string; feeKobo: number; link: string }) =>
  ({ "1": o.child, "2": o.school, "3": o.className, "4": o.link });

export function testMessage(o: { school: string; child: string; kind: TestKind; when: string; place: string; note: string | null }): string {
  return `${o.school}: ${o.child}'s ${TEST_LABEL[o.kind]} is on ${o.when}, at ${o.place}.${o.note ? ` ${o.note}` : ""} Please contact the school if you can't make it.`;
}
export const testVars = (o: { school: string; child: string; kind: TestKind; when: string; place: string; note: string | null }) =>
  ({ "1": o.child, "2": o.school, "3": TEST_LABEL[o.kind], "4": o.when, "5": o.place });

export function offerMessage(o: { school: string; child: string; className: string; admissionNo: string; billLink: string | null; portal: string; note: string | null }): string {
  return [
    `${o.school}: congratulations! ${o.child} has been offered a place in ${o.className}. Admission number: ${o.admissionNo}.`,
    o.note,
    o.billLink ? `The first bill is here, and you can pay online: ${o.billLink}` : null,
    `Sign in to the parent portal with this phone number: ${o.portal}`,
  ].filter(Boolean).join(" ");
}
export function declineMessage(o: { school: string; child: string; note: string | null }): string {
  return `${o.school}: thank you for applying. We are sorry we can't offer ${o.child} a place this time.${o.note ? ` ${o.note}` : ""}`;
}
/** The decision template takes the school, the child, and the message itself (an offer or a decline). */
export const decisionVars = (o: { school: string; child: string; text: string }) => ({ "1": o.school, "2": o.child, "3": o.text });
