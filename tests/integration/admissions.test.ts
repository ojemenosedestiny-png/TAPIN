/**
 * Step 8 part F, admissions, against the real database: two throwaway schools, deleted after (with their files).
 * Nothing is sent to anyone (messages are only queued, to made-up numbers, and deleted with the schools). Flutterwave is faked.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/admissions.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_FEE } from "@/lib/payment-fee";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import type { CheckoutConfig, CheckoutStatus } from "@/lib/flutterwave";
import type { PayDeps } from "@/lib/admissions-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;
const tag = `admissions-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const TZ = "Africa/Lagos";
const PHONE = `+234700009${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const PHONE2 = `+234700019${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;

let db: SupabaseClient;
let as: typeof import("@/lib/admissions-server");
const ids: Record<string, string> = {};
const codes: Record<string, string> = {};
const logins: string[] = [];
const clients: Record<string, SupabaseClient> = {};

const opay = new Map<string, CheckoutStatus>();
const cfg: CheckoutConfig = { key: "test" };
const deps: PayDeps = {
  fee: NO_FEE, // these tests check the amounts without a payment fee; the fee has its own test
  config: () => cfg,
  create: async (_c, o) => ({ ok: true, url: `https://sandbox.invalid/pay/${o.reference}`, orderNo: null }),
  query: async (_c, reference) => opay.get(reference) ?? null,
  send: false,
};
const paid = (reference: string, naira: number): NonNullable<CheckoutStatus> => ({ status: "SUCCESS", flutterwave: "successful", amountNaira: naira, currency: "NGN", reference, orderNo: "1001" });
const pdf = (name = "birth.pdf") => new File([new TextEncoder().encode("%PDF-1.4\n%test\n")], name, { type: "application/pdf" });

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function login(key: string, row: Record<string, unknown>) {
  const email = `${tag}-${key}@example.com`;
  const { data: u, error: e0 } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  if (e0) throw new Error(e0.message);
  logins.push(u.user!.id);
  const { error: e1 } = await db.from("users").insert({ id: u.user!.id, email, name: key, ...row });
  if (e1) throw new Error(e1.message);
  ids[key] = u.user!.id;
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  clients[key] = c;
}
const count = async (key: string, table: string) => ((await clients[key]!.from(table).select("*")).data ?? []).length;
const app = async (code: string) => (await db.from("admission_applications").select("*").eq("code", code).single()).data as Record<string, unknown>;
const messages = async (type: string) => (await db.from("sms_logs").select("phone, message, vars, dedupe_key, guardian_id, student_id").eq("school_id", ids.A!).eq("type", type)).data ?? [];
const feeWallet = async () => Number((await db.from("wallets").select("balance_kobo").eq("school_id", ids.A!).eq("kind", "school_fees").maybeSingle()).data?.balance_kobo ?? 0);
const form = (o: Record<string, unknown> = {}) => ({
  class_id: ids.cA!, child_first: "Ada", child_last: "Obi", child_other: null, date_of_birth: "2019-03-04", gender: "female" as const,
  previous_school: "Little Stars", health_note: "Peanut allergy", parent_name: "Ngozi Obi", parent_phone: PHONE, parent_email: null,
  relationship: "Mother", address: null, consent: "on" as const, ...o,
});

describe.skipIf(!enabled)("admissions", { timeout: 90_000 }, () => {
  beforeAll(async () => {
    as = await import("@/lib/admissions-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "premium", timezone: TZ });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium", timezone: TZ });
    ids.cA = await ins("classes", { school_id: ids.A, name: "Primary 1" });
    ids.cA2 = await ins("classes", { school_id: ids.A, name: "Primary 2" });
    ids.cB = await ins("classes", { school_id: ids.B, name: "Primary 1" });
    ids.term = await ins("fee_terms", { school_id: ids.A, name: "First Term", due_on: "2027-09-15" });
    await ins("fee_items", { school_id: ids.A, term_id: ids.term, class_id: null, kind: "tuition", label: "Tuition", amount_kobo: 15_000_000 });
    // An existing child in the same class: the new child's bill must not touch theirs.
    ids.old = await ins("students", { school_id: ids.A, class_id: ids.cA, first_name: "Old", last_name: "Pupil", admission_no: `OLD-${Date.now()}` });
    await login("director", { role: "director", school_id: ids.A });
    await login("admin", { role: "school_admin", school_id: ids.A });
    await login("teacher", { role: "teacher", school_id: ids.A });
    await login("accountant", { role: "accountant", school_id: ids.A });
    await login("directorB", { role: "director", school_id: ids.B });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    const { data: files } = await db.from("admission_documents").select("path").in("school_id", [ids.A, ids.B].filter(Boolean));
    const paths = (files ?? []).map((f) => f.path as string);
    if (paths.length) await db.storage.from("admissions").remove(paths);
    for (const id of [ids.A, ids.B]) if (id) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  }, 120_000);

  it("settings: closed until a class is chosen and the form is opened", async () => {
    expect((await as.applyInfo(db, ids.A!))?.open).toBe(false);
    const base = { intro: null, documents: ["Birth certificate", "Last school report"], number_prefix: "T/2027/", next_number: 1, form_fee: 500_000 };
    expect((await as.saveAdmissionSettings(db, ids.A!, ids.admin!, { ...base, open: true, class_ids: [] })).ok).toBe(false);
    // Another school's class can't be added.
    expect((await as.saveAdmissionSettings(db, ids.A!, ids.admin!, { ...base, open: true, class_ids: [ids.cB!] })).ok).toBe(false);
    expect((await as.saveAdmissionSettings(db, ids.A!, ids.admin!, { ...base, open: true, class_ids: [ids.cA!, ids.cA2!] })).ok).toBe(true);
    const info = await as.applyInfo(db, ids.A!);
    expect(info).toMatchObject({ open: true, feeKobo: 500_000 });
    expect(info!.classes.map((c) => c.name)).toEqual(["Primary 1", "Primary 2"]);
    expect((await as.applyInfo(db, ids.B!))?.open).toBe(false);
  });

  it("the public form: unpaid until the fee is paid, and hidden from the office until then", async () => {
    const r = await as.createApplication(db, ids.A!, form(), { send: false });
    expect(r.ok && r.status).toBe("unpaid");
    codes.ada = r.ok ? r.code : "";
    // The same family again: the first application is kept.
    const again = await as.createApplication(db, ids.A!, form({ child_first: "ada" }), { send: false });
    expect(again.ok && again.code).toBe(codes.ada);
    // Another school's class, or a school that isn't open, is refused.
    expect((await as.createApplication(db, ids.A!, form({ class_id: ids.cB!, child_first: "Zed" }), { send: false })).ok).toBe(false);
    expect((await as.createApplication(db, ids.B!, form({ class_id: ids.cB!, child_first: "Zed" }), { send: false })).ok).toBe(false);
    expect(await as.applicationList(db, ids.A!, "open")).toEqual([]);
    expect((await as.applicationCounts(db, ids.A!))).toEqual({ open: 0, unpaid: 1, accepted: 0, declined: 0 });
    expect(await messages("admission_received")).toEqual([]);
    const pub = await as.applicationByCode(db, codes.ada!);
    expect(pub).toMatchObject({ child: "Ada Obi", className: "Primary 1", status: "unpaid", paid: false, feeKobo: 500_000 });
    expect(await as.applicationByCode(db, "0000000000000000")).toBeNull();
  });

  it("documents: photos and PDFs only, one at a time, removable while open", async () => {
    expect((await as.addDocument(db, codes.ada!, "Birth certificate", pdf())).ok).toBe(true);
    expect((await as.addDocument(db, codes.ada!, "Last school report", new File(["<html>"], "x.pdf", { type: "application/pdf" }))).ok).toBe(false);
    expect((await as.addDocument(db, codes.ada!, "Other", new File(["hi"], "x.txt", { type: "text/plain" }))).ok).toBe(false);
    expect((await as.addDocument(db, codes.ada!, "Other", pdf("extra.pdf"))).ok).toBe(true);
    const docs = (await as.applicationByCode(db, codes.ada!))!.documents;
    expect(docs.map((d) => d.label)).toEqual(["Birth certificate", "Other"]);
    expect((await as.removeDocument(db, codes.ada!, docs[1]!.id)).ok).toBe(true);
    const { data: rows } = await db.from("admission_documents").select("path").eq("school_id", ids.A!);
    expect(rows).toHaveLength(1);
    expect((rows![0]!.path as string).startsWith(`${ids.A}/`)).toBe(true);
  });

  it("the form fee: counted once through the ledger, and only the right amount", async () => {
    expect((await as.startAdmissionPayment(db, codes.ada!, {}, { ...deps, config: () => null })).ok).toBe(false);
    const s = await as.startAdmissionPayment(db, codes.ada!, {}, deps);
    expect(s.ok).toBe(true);
    const ref = s.ok ? s.reference : "";
    expect(await as.settleAdmissionPayment(db, ref, deps)).toMatchObject({ status: "pending", code: codes.ada });
    opay.set(ref, paid(ref, 4_000)); // less than the fee
    expect((await as.settleAdmissionPayment(db, ref, deps)).status).toBe("pending");
    opay.set(ref, paid(ref, 5_000));
    expect((await as.settleAdmissionPayment(db, ref, deps)).status).toBe("paid");
    expect((await as.settleAdmissionPayment(db, ref, deps)).status).toBe("paid");
    expect((await as.sweepAdmissionPayments(db, deps)).paid).toBe(0);
    expect(await feeWallet()).toBe(500_000);
    const { data: tx } = await db.from("ledger_transactions").select("kind, amount_kobo").eq("reference", `adm:${ref}`);
    expect(tx).toEqual([{ kind: "admission_fee", amount_kobo: 500_000 }]);
    expect((await app(codes.ada!)).status).toBe("new");
    const received = await messages("admission_received");
    expect(received).toHaveLength(1);
    expect(received[0]!.message).toContain("form fee of ₦5,000");
    expect((received[0]!.vars as Record<string, string>)["4"]).toContain(`/apply/${codes.ada}`);
    expect((await db.from("notifications").select("kind").eq("school_id", ids.A!).eq("kind", "admission")).data).toHaveLength(1);
    // A second payment can't be started once paid.
    expect((await as.startAdmissionPayment(db, codes.ada!, {}, deps)).ok).toBe(false);
    const { data: auditRow } = await db.rpc("ledger_audit", { p_school: ids.A });
    expect(auditRow).toMatchObject({ unbalanced: 0, wallet_mismatches: 0 });
  });

  it("waive, book a test, accept: one student, the parent linked, one bill for this child only", async () => {
    const r = await as.createApplication(db, ids.A!, form({ child_first: "Bayo", parent_phone: PHONE2, parent_name: "Tunde Ade" }), { send: false });
    codes.bayo = r.ok ? r.code : "";
    const bayo = await app(codes.bayo!);
    // Another school can't touch it.
    expect((await as.waiveFee(db, ids.B!, bayo.id as string, ids.admin!, { send: false })).ok).toBe(false);
    expect((await as.waiveFee(db, ids.A!, bayo.id as string, ids.admin!, { send: false })).ok).toBe(true);
    expect((await as.waiveFee(db, ids.A!, bayo.id as string, ids.admin!, { send: false })).ok).toBe(false);
    expect((await app(codes.bayo!)).status).toBe("new");

    const ada = await app(codes.ada!);
    const future = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(Date.now() + 7 * 86_400_000));
    expect((await as.scheduleTest(db, ids.A!, ada.id as string, { kind: "test", date: "2020-01-01", time: "09:00", place: "Hall", note: null }, { send: false })).ok).toBe(false);
    expect((await as.scheduleTest(db, ids.A!, ada.id as string, { kind: "test", date: future, time: "09:00", place: "School hall", note: "Bring a pencil." }, { send: false })).ok).toBe(true);
    expect((await app(codes.ada!)).status).toBe("test");
    const test = await messages("admission_test");
    expect(test).toHaveLength(1);
    expect(test[0]!.message).toContain("9:00 AM, at School hall. Bring a pencil.");
    expect((await as.applicationList(db, ids.A!, "open")).map((x) => x.child)).toEqual(["Ada Obi", "Bayo Obi"]);

    const before = (await db.from("fee_bills").select("id").eq("school_id", ids.A!)).data?.length ?? 0;
    const acc = await as.acceptApplication(db, { schoolId: ids.A!, id: ada.id as string, actor: ids.admin!, classId: ids.cA!, admissionNo: null, termId: ids.term!, note: "Resumption is on Monday." }, { send: false });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;
    expect(acc.admissionNo).toBe("T/2027/0001");
    const { data: student } = await db.from("students").select("first_name, last_name, class_id, admission_no, date_of_birth, medical_note").eq("id", acc.studentId).single();
    expect(student).toMatchObject({ first_name: "Ada", last_name: "Obi", class_id: ids.cA, admission_no: "T/2027/0001", date_of_birth: "2019-03-04", medical_note: "Peanut allergy" });
    const { data: guardian } = await db.from("guardians").select("id, name, phone, channel").eq("school_id", ids.A!).eq("phone", PHONE).single();
    expect(guardian).toMatchObject({ name: "Ngozi Obi", channel: "whatsapp" });
    expect((await db.from("student_guardians").select("guardian_id").eq("student_id", acc.studentId)).data).toEqual([{ guardian_id: guardian!.id }]);
    const bills = (await db.from("fee_bills").select("id, student_id, total_kobo").eq("school_id", ids.A!)).data ?? [];
    expect(bills.length).toBe(before + 1);
    expect(bills.find((b) => b.id === acc.billId)).toMatchObject({ student_id: acc.studentId, total_kobo: 15_000_000 });
    expect(bills.some((b) => b.student_id === ids.old)).toBe(false);
    const offer = await messages("admission_decision");
    expect(offer).toHaveLength(1);
    expect(offer[0]).toMatchObject({ phone: PHONE, guardian_id: guardian!.id, student_id: acc.studentId });
    expect(offer[0]!.message).toContain("T/2027/0001");
    expect(offer[0]!.message).toContain("/pay/");
    expect(offer[0]!.message).toContain("Resumption is on Monday.");
    expect((await as.applicationByCode(db, codes.ada!))).toMatchObject({ status: "accepted", admissionNo: "T/2027/0001" });
    // Once decided, it can't be accepted again or changed.
    expect((await as.acceptApplication(db, { schoolId: ids.A!, id: ada.id as string, actor: ids.admin!, classId: ids.cA!, admissionNo: null, termId: null, note: null }, { send: false })).ok).toBe(false);
    expect((await as.addDocument(db, codes.ada!, "Other", pdf())).ok).toBe(false);
    // A typed number that's taken is refused; the counter moved on.
    expect((await as.acceptApplication(db, { schoolId: ids.A!, id: bayo.id as string, actor: ids.admin!, classId: ids.cA2!, admissionNo: "t/2027/0001", termId: null, note: null }, { send: false })).ok).toBe(false);
    expect((await as.acceptOptions(db, ids.A!)).nextNumber).toBe("T/2027/0002");
  });

  it("decline: a polite message, and the documents go after 6 months", async () => {
    const bayo = await app(codes.bayo!);
    await as.addDocument(db, codes.bayo!, "Birth certificate", pdf());
    expect((await as.declineApplication(db, ids.A!, bayo.id as string, ids.admin!, "Try again next term.", { send: false })).ok).toBe(true);
    expect((await as.declineApplication(db, ids.A!, bayo.id as string, ids.admin!, null, { send: false })).ok).toBe(false);
    const msg = (await messages("admission_decision")).find((m) => m.phone === PHONE2);
    expect(msg!.message).toContain("can't offer Bayo a place this time. Try again next term.");
    // Six months on, the clean-up removes the files and keeps the record.
    await db.from("admission_applications").update({ decided_at: new Date(Date.now() - 200 * 86_400_000).toISOString() }).eq("id", bayo.id as string);
    const out = await as.cleanupAdmissions(db, new Date(), [ids.A!, ids.B!]);
    expect(out.documents).toBe(1);
    expect((await app(codes.bayo!)).documents_removed_at).not.toBeNull();
    expect((await db.from("admission_documents").select("id").eq("application_id", bayo.id as string)).data).toEqual([]);
  });

  it("unpaid applications are removed after 7 days", async () => {
    const r = await as.createApplication(db, ids.A!, form({ child_first: "Chidi" }), { send: false });
    const code = r.ok ? r.code : "";
    await as.addDocument(db, code, "Birth certificate", pdf());
    expect((await as.cleanupAdmissions(db, new Date(), [ids.A!])).unpaid).toBe(0);
    await db.from("admission_applications").update({ created_at: new Date(Date.now() - 8 * 86_400_000).toISOString() }).eq("code", code);
    expect((await as.cleanupAdmissions(db, new Date(), [ids.A!])).unpaid).toBe(1);
    expect(await as.applicationByCode(db, code)).toBeNull();
  });

  it("walls, roles, and module off", async () => {
    { const { error } = await db.from("admission_settings").insert({ school_id: ids.B, open: false }); if (error) throw new Error(error.message); }
    for (const k of ["director", "admin"]) {
      expect(await count(k, "admission_settings")).toBe(1);
      expect(await count(k, "admission_applications")).toBe(2);
      expect(await count(k, "admission_documents")).toBe(1);
      expect(await count(k, "admission_payments")).toBe(1);
    }
    for (const k of ["teacher", "accountant"]) {
      for (const t of ["admission_settings", "admission_applications", "admission_documents", "admission_payments"]) expect(await count(k, t)).toBe(0);
    }
    expect(await count("directorB", "admission_settings")).toBe(1);
    expect(await count("directorB", "admission_applications")).toBe(0);
    // Signed-out visitors see nothing.
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("admission_applications").select("id")).data ?? []).toEqual([]);
    // No writes from the browser, and the files only through the server's short links.
    const { data: changed } = await clients.director!.from("admission_applications").update({ status: "accepted" }).eq("code", codes.bayo!).select("id");
    expect(changed ?? []).toEqual([]);
    const { error } = await clients.director!.from("admission_settings").update({ open: true }).eq("school_id", ids.A!).select("school_id").single();
    expect(error).not.toBeNull();
    const { data: doc } = await db.from("admission_documents").select("path").eq("school_id", ids.A!).limit(1).single();
    expect((await clients.director!.storage.from("admissions").download(doc!.path as string)).error).not.toBeNull();
    expect((await anon.storage.from("admissions").download(doc!.path as string)).error).not.toBeNull();
    expect((await clients.director!.rpc("admissions_accept", { p_application: randomUUID(), p_actor: ids.director, p_class: ids.cA })).error).not.toBeNull();
    // Module off hides everything, and the public form says it isn't available.
    await db.from("school_modules").upsert({ school_id: ids.A, module: "admissions", enabled: false });
    expect(await count("director", "admission_applications")).toBe(0);
    expect(await as.applyInfo(db, ids.A!)).toBeNull();
    expect(await as.applicationByCode(db, codes.ada!)).toBeNull();
    await db.from("school_modules").delete().eq("school_id", ids.A!).eq("module", "admissions");
    expect(await count("director", "admission_applications")).toBe(2);
  });
});
