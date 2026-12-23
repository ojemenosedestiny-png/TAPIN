import { describe, expect, it } from "vitest";
import {
  ADM_PAY_REF, APPLICATION_CODE, MAX_DOCUMENT_BYTES, acceptSchema, admissionNumber, applicationSchema, declineMessage, decisionVars, documentExt,
  documentLooksRight, offerMessage, receivedMessage, receivedVars, safeFileName, scheduleSchema, settingsSchema, testMessage, testVars, testWhen,
} from "@/lib/admissions";
import { canAccess, canAccessAs, areaForPath } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { FEATURE_PLAN, SCHOOL_FEATURES } from "@/lib/plans";
import { MESSAGE_KINDS } from "@/lib/whatsapp-templates";
import { BACKUP_TABLES } from "@/lib/backup";
import { TRANSACTIONAL_TYPES } from "@/lib/alerts";

const CLASS = "6f1f8a52-3c3b-4d3e-9b1a-2f5c6d7e8f90";
const form = (o: Record<string, string> = {}) => ({
  class_id: CLASS, child_first: " Ada ", child_last: "Obi", date_of_birth: "2019-03-04", gender: "female",
  parent_name: "Ngozi Obi", parent_phone: "0803 123 4567", consent: "on", ...o,
});

describe("the application form", () => {
  it("reads a good form, tidying names and the phone number", () => {
    const r = applicationSchema.safeParse(form({ parent_email: " Ngozi@Example.com ", child_other: "", address: "" }));
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.child_first).toBe("Ada");
    expect(r.data.parent_phone).toBe("+2348031234567");
    expect(r.data.parent_email).toBe("ngozi@example.com");
    expect(r.data.child_other).toBeNull();
    expect(r.data.address).toBeNull();
  });
  it("needs a class, a real date of birth, a Nigerian number and consent", () => {
    const bad = (o: Record<string, string>, key: string) => {
      const r = applicationSchema.safeParse(form(o));
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues.map((i) => i.path[0])).toContain(key);
    };
    bad({ class_id: "" }, "class_id");
    bad({ date_of_birth: "1980-01-01" }, "date_of_birth");
    bad({ date_of_birth: "2999-01-01" }, "date_of_birth");
    bad({ parent_phone: "12345" }, "parent_phone");
    bad({ consent: "" }, "consent");
    bad({ gender: "x" }, "gender");
    bad({ parent_email: "not-an-email" }, "parent_email");
    bad({ health_note: "x".repeat(501) }, "health_note");
  });
});

describe("settings, booking and accepting", () => {
  const settings = (o: Record<string, unknown> = {}) => settingsSchema.safeParse({
    open: true, form_fee: "5,000", intro: "", class_ids: [CLASS], documents: ["Birth certificate"], number_prefix: "NWE/2027/", next_number: "1", ...o,
  });
  it("the form fee is naira, 0 for free, up to ₦100,000", () => {
    const ok = settings();
    expect(ok.success && ok.data.form_fee).toBe(500_000);
    const free = settings({ form_fee: "0" });
    expect(free.success && free.data.form_fee).toBe(0);
    expect(settings({ form_fee: "100001" }).success).toBe(false);
    expect(settings({ form_fee: "abc" }).success).toBe(false);
  });
  it("number prefixes are plain; up to 8 documents", () => {
    expect(settings({ number_prefix: "NWE<script>" }).success).toBe(false);
    expect(settings({ documents: Array.from({ length: 9 }, (_, i) => `Doc ${i}`) }).success).toBe(false);
    expect(settings({ next_number: "0" }).success).toBe(false);
  });
  it("booking needs a date, a time and a place", () => {
    expect(scheduleSchema.safeParse({ kind: "test", date: "2027-01-16", time: "09:00", place: "Hall", note: "" }).success).toBe(true);
    expect(scheduleSchema.safeParse({ kind: "test", date: "2027-01-16", time: "25:00", place: "Hall" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ kind: "exam", date: "2027-01-16", time: "09:00", place: "Hall" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ kind: "interview", date: "2027-01-16", time: "09:00", place: " " }).success).toBe(false);
  });
  it("accepting: an empty number or term means the next number and no bill", () => {
    const r = acceptSchema.safeParse({ class_id: CLASS, admission_no: " ", term_id: "", note: "" });
    expect(r.success && [r.data.admission_no, r.data.term_id, r.data.note]).toEqual([null, null, null]);
  });
  it("admission numbers: the prefix and a four-figure running number", () => {
    expect(admissionNumber("NWE/2027/", 1)).toBe("NWE/2027/0001");
    expect(admissionNumber("", 42)).toBe("0042");
    expect(admissionNumber("A-", 12345)).toBe("A-12345");
  });
});

describe("documents and codes", () => {
  it("photos and PDFs only, checked by their first bytes", () => {
    expect(documentExt("image/jpeg")).toBe("jpg");
    expect(documentExt("application/pdf")).toBe("pdf");
    expect(documentExt("text/html")).toBeNull();
    expect(documentLooksRight("application/pdf", new TextEncoder().encode("%PDF-1.7"))).toBe(true);
    expect(documentLooksRight("image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(documentLooksRight("image/png", new TextEncoder().encode("<html>"))).toBe(false);
    expect(MAX_DOCUMENT_BYTES).toBe(4 * 1024 * 1024);
    expect(safeFileName("../../etc/<passwd>.pdf", "pdf")).not.toMatch(/[<>/]/);
    expect(safeFileName("@@@", "pdf")).toBe("document.pdf");
  });
  it("private codes and payment references", () => {
    expect(APPLICATION_CODE.test("0123456789abcdef")).toBe(true);
    expect(APPLICATION_CODE.test("0123456789ABCDEF")).toBe(false);
    expect(ADM_PAY_REF.test("TAPIN-ADM-0123456789AB")).toBe(true);
    expect(ADM_PAY_REF.test("TAPIN-FEE-0123456789AB")).toBe(false);
  });
});

describe("messages to the family", () => {
  const school = "New World Emerald";
  it("received: says the fee only when one was paid, and carries the private link", () => {
    const o = { school, child: "Ada Obi", className: "Primary 1", feeKobo: 500_000, link: "https://emerald.tapinsafe.app/apply/0123456789abcdef" };
    expect(receivedMessage(o)).toContain("form fee of ₦5,000");
    expect(receivedMessage({ ...o, feeKobo: 0 })).not.toContain("form fee");
    expect(receivedVars(o)).toEqual({ "1": "Ada Obi", "2": school, "3": "Primary 1", "4": o.link });
  });
  it("test: Lagos time, place and what to bring", () => {
    const when = testWhen("2027-01-16T08:00:00Z");
    expect(when).toBe("Saturday 16 January at 9:00 AM");
    const t = testMessage({ school, child: "Ada Obi", kind: "test", when, place: "School hall", note: "Bring a pencil." });
    expect(t).toContain("entrance test is on Saturday 16 January at 9:00 AM, at School hall. Bring a pencil.");
    expect(testVars({ school, child: "Ada Obi", kind: "interview", when, place: "Office", note: null })["3"]).toBe("interview");
  });
  it("offer: admission number, bill link only when there is one, and the parent sign-in", () => {
    const base = { school, child: "Ada Obi", className: "Primary 1", admissionNo: "NWE/2027/0001", portal: "https://emerald.tapinsafe.app/parent/login", note: null };
    const withBill = offerMessage({ ...base, billLink: "https://tapinsafe.app/pay/abc" });
    expect(withBill).toContain("NWE/2027/0001");
    expect(withBill).toContain("https://tapinsafe.app/pay/abc");
    expect(offerMessage({ ...base, billLink: null })).not.toContain("bill");
    expect(decisionVars({ school, child: "Ada", text: withBill })).toEqual({ "1": school, "2": "Ada", "3": withBill });
  });
  it("decline is polite and adds the note", () => {
    expect(declineMessage({ school, child: "Ada", note: "Try again next term." })).toBe(`${school}: thank you for applying. We are sorry we can't offer Ada a place this time. Try again next term.`);
  });
});

describe("admissions in the app", () => {
  it("only the Director and school admin review applications", () => {
    for (const r of ["director", "school_admin"] as const) expect(canAccess(r, "admissions")).toBe(true);
    for (const r of ["teacher", "nurse", "accountant", "cashier", "transport", "super_admin"] as const) expect(canAccess(r, "admissions")).toBe(false);
    expect(canAccessAs("director", "admissions", "church")).toBe(false);
    expect(canAccessAs("director", "admissions", "organisation")).toBe(false);
    expect(areaForPath("/admissions/settings")).toBe("admissions");
    expect(areaForPath("/apply")).toBeNull(); // the public form needs no sign-in
  });
  it("the menu item needs the admissions feature", () => {
    expect(navFor("director").find((i) => i.href === "/admissions")?.feature).toBe("admissions");
    expect(navFor("teacher").some((i) => i.href === "/admissions")).toBe(false);
  });
  it("is a Premium school feature", () => {
    expect(FEATURE_PLAN.admissions).toBe("premium");
    expect(SCHOOL_FEATURES).toContain("admissions");
  });
  it("messages and backups", () => {
    expect(MESSAGE_KINDS.map((k) => k.type)).toEqual(expect.arrayContaining(["admission_received", "admission_test", "admission_decision"]));
    expect(TRANSACTIONAL_TYPES.has("admission_received")).toBe(true);
    expect(BACKUP_TABLES.map((t) => t.name)).toEqual(expect.arrayContaining(["admission_settings", "admission_applications", "admission_documents", "admission_payments"]));
  });
});
