/**
 * Admissions (step 8, part F), server only. Reads and writes with the admin client after the caller has checked
 * who is asking: the office pages check the role, the feature and the school; the public form and status page go by
 * the school's address and the family's private code.
 *
 * The form fee goes through OPay like school fees: TapIn asks OPay how a payment stands (signed; never trusts who
 * called), then the ledger moves the money from the school's clearing wallet to its school_fees wallet under
 * "adm:<reference>", so it counts once, and it is paid out with the school's fees.
 * Children's names never go into logs or error messages.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createCashier, opayConfig, opayPaid, queryCashier, type OpayConfig } from "@/lib/opay";
import { ensureWallet, post, transfer } from "@/lib/wallet";
import { processOutbox } from "@/lib/alerts";
import { schoolHas } from "@/lib/plans";
import { PAUSED_MONEY, isSuspended } from "@/lib/suspension";
import { SITE_URL } from "@/lib/site";
import { schoolAddress } from "@/lib/school-site";
import { payUrl } from "@/lib/fees";
import {
  ADM_PAY_REF, ADM_PAYMENT_EXPIRE_MS, APPLICATION_CODE, DECLINED_DOCS_KEEP_DAYS, MAX_DOCUMENTS, MAX_DOCUMENT_BYTES, UNPAID_KEEP_DAYS,
  admissionLedgerReference, admissionNumber, childName, declineMessage, decisionVars, documentExt, documentLooksRight, offerMessage,
  receivedMessage, receivedVars, safeFileName, testMessage, testVars, testWhen,
  type AdmissionStatus, type ApplicationInput, type SettingsInput, type TestKind,
} from "@/lib/admissions";

type Db = SupabaseClient;
export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
export const DOCS_BUCKET = "admissions";

export const newApplicationCode = () => randomBytes(8).toString("hex");
/** TAPIN-ADM-1A2B3C4D5E6F */
export const newAdmissionPaymentReference = () => `TAPIN-ADM-${randomBytes(6).toString("hex").toUpperCase()}`;

// ------------------------------------------------------------------ settings

export type AdmissionSettings = {
  open: boolean; formFeeKobo: number; intro: string | null; classIds: string[]; documents: string[]; numberPrefix: string; nextNumber: number;
};
const DEFAULT_SETTINGS: AdmissionSettings = {
  open: false, formFeeKobo: 0, intro: null, classIds: [], documents: ["Birth certificate", "Last school report"], numberPrefix: "", nextNumber: 1,
};

export async function admissionSettings(db: Db, schoolId: string): Promise<AdmissionSettings> {
  const { data } = await db.from("admission_settings").select("open, form_fee_kobo, intro, class_ids, documents, number_prefix, next_number").eq("school_id", schoolId).maybeSingle();
  if (!data) return DEFAULT_SETTINGS;
  return {
    open: data.open as boolean, formFeeKobo: Number(data.form_fee_kobo), intro: data.intro as string | null, classIds: (data.class_ids as string[]) ?? [],
    documents: (data.documents as string[]) ?? [], numberPrefix: (data.number_prefix as string) ?? "", nextNumber: Number(data.next_number),
  };
}

export async function saveAdmissionSettings(db: Db, schoolId: string, actor: string, s: SettingsInput): Promise<Result> {
  const ids = [...new Set(s.class_ids)];
  if (ids.length) {
    const { data } = await db.from("classes").select("id").eq("school_id", schoolId).in("id", ids);
    if ((data ?? []).length !== ids.length) return { ok: false, error: "One of the classes wasn't found. Refresh and try again." };
  }
  if (s.open && !ids.length) return { ok: false, error: "Choose at least one class that takes applications before opening." };
  const docs = [...new Set(s.documents.map((d) => d.trim()).filter(Boolean))];
  const { error } = await db.from("admission_settings").upsert({
    school_id: schoolId, open: s.open, form_fee_kobo: s.form_fee, intro: s.intro, class_ids: ids, documents: docs,
    number_prefix: s.number_prefix, next_number: s.next_number, updated_by: actor, updated_at: new Date().toISOString(),
  });
  if (error) { console.error("admission settings", error.code); return { ok: false, error: "Couldn't save the settings. Try again." }; }
  return { ok: true };
}

// ------------------------------------------------------------------ the public form

export type ApplySchool = { id: string; name: string; slug: string | null };
export type ApplyInfo = { open: boolean; feeKobo: number; intro: string | null; classes: { id: string; name: string }[]; documents: string[] };

/** What the public form shows. Null when the school doesn't have admissions (the page then says it isn't available). */
export async function applyInfo(db: Db, schoolId: string): Promise<ApplyInfo | null> {
  if (!(await schoolHas(db, schoolId, "admissions"))) return null;
  const s = await admissionSettings(db, schoolId);
  const { data } = s.classIds.length ? await db.from("classes").select("id, name").eq("school_id", schoolId).in("id", s.classIds).order("name") : { data: [] };
  const classes = (data ?? []) as { id: string; name: string }[];
  const open = s.open && classes.length > 0 && !(await isSuspended(db, schoolId));
  return { open, feeKobo: s.formFeeKobo, intro: s.intro, classes, documents: s.documents };
}

/** The school's own address for links in messages (TapIn's address when it has none). */
export function schoolBase(slug: string | null): string {
  return slug ? `https://${schoolAddress(slug)}` : SITE_URL;
}
export const statusLink = (slug: string | null, code: string) => `${schoolBase(slug)}/apply/${code}`;

type AppRow = {
  id: string; school_id: string; code: string; status: AdmissionStatus; class_id: string | null; class_name: string;
  child_first: string; child_last: string; child_other: string | null; date_of_birth: string | null; gender: string | null; previous_school: string | null;
  health_note: string | null; parent_name: string; parent_phone: string; parent_email: string | null; relationship: string | null; address: string | null;
  fee_kobo: number; paid_at: string | null; waived_by: string | null; test_kind: TestKind | null; test_at: string | null; test_place: string | null; test_note: string | null;
  decided_at: string | null; decision_note: string | null; student_id: string | null; bill_id: string | null; admission_no: string | null;
  documents_removed_at: string | null; created_at: string;
};
const APP_COLS = "id, school_id, code, status, class_id, class_name, child_first, child_last, child_other, date_of_birth, gender, previous_school, health_note, parent_name, parent_phone, parent_email, relationship, address, fee_kobo, paid_at, waived_by, test_kind, test_at, test_place, test_note, decided_at, decision_note, student_id, bill_id, admission_no, documents_removed_at, created_at";

async function schoolOf(db: Db, schoolId: string): Promise<{ name: string; slug: string | null; timezone: string }> {
  const { data } = await db.from("schools").select("name, slug, timezone").eq("id", schoolId).single();
  return { name: (data?.name as string) ?? "School", slug: (data?.slug as string | null) ?? null, timezone: (data?.timezone as string) ?? "Africa/Lagos" };
}

/** Queues messages to the applying parent (and sends them now unless told not to). */
async function queue(db: Db, schoolId: string, rows: Record<string, unknown>[], send: boolean) {
  if (!rows.length) return;
  const { error } = await db.from("sms_logs").upsert(rows.map((r) => ({ school_id: schoolId, ...r })), { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (error) console.error("admission message", error.code);
  else if (send) await processOutbox(db, { schoolId, limit: 10 }).catch((e) => console.error("admission message send", (e as Error).message));
}

/** "We have it" to the parent, and a notice on the office's dashboard. Once per application. */
async function announce(db: Db, a: Pick<AppRow, "id" | "school_id" | "code" | "child_first" | "child_last" | "class_name" | "fee_kobo" | "parent_phone">, feePaid: boolean, send: boolean) {
  const school = await schoolOf(db, a.school_id);
  const o = { school: school.name, child: childName(a), className: a.class_name, feeKobo: feePaid ? Number(a.fee_kobo) : 0, link: statusLink(school.slug, a.code) };
  await db.from("notifications").insert({
    school_id: a.school_id, kind: "admission", dedupe_key: `admission:${a.id}`,
    message: `New application: ${a.child_first} ${a.child_last.slice(0, 1)}. for ${a.class_name}.`,
  }).then(({ error }) => error && error.code !== "23505" && console.error("admission notice", error.code));
  await queue(db, a.school_id, [{ phone: a.parent_phone, type: "admission_received", message: receivedMessage(o), vars: receivedVars(o), dedupe_key: `admission_received:${a.id}` }], send);
}

/** A new application from the public form. Unpaid until the form fee is paid; straight in when the form is free. */
export async function createApplication(db: Db, schoolId: string, input: ApplicationInput, opts: { send?: boolean } = {}): Promise<Result<{ code: string; status: AdmissionStatus }>> {
  const info = await applyInfo(db, schoolId);
  if (!info?.open) return { ok: false, error: "Applications are closed at the moment. Please check with the school." };
  const cls = info.classes.find((c) => c.id === input.class_id);
  if (!cls) return { ok: false, error: "That class isn't taking applications. Please choose another." };
  // One family applying twice for the same child: keep the first (still open) application.
  const { data: same } = await db.from("admission_applications").select("code, status").eq("school_id", schoolId).eq("parent_phone", input.parent_phone)
    .ilike("child_first", input.child_first).ilike("child_last", input.child_last).in("status", ["unpaid", "new", "test"]).limit(1).maybeSingle();
  if (same) return { ok: true, code: same.code as string, status: same.status as AdmissionStatus };

  const free = info.feeKobo === 0;
  const code = newApplicationCode();
  const { data, error } = await db.from("admission_applications").insert({
    school_id: schoolId, code, status: free ? "new" : "unpaid", class_id: cls.id, class_name: cls.name,
    child_first: input.child_first, child_last: input.child_last, child_other: input.child_other, date_of_birth: input.date_of_birth, gender: input.gender,
    previous_school: input.previous_school, health_note: input.health_note, parent_name: input.parent_name, parent_phone: input.parent_phone,
    parent_email: input.parent_email, relationship: input.relationship, address: input.address, fee_kobo: info.feeKobo, paid_at: free ? new Date().toISOString() : null,
  }).select(APP_COLS).single();
  if (error || !data) { console.error("application insert", error?.code); return { ok: false, error: "Sorry, the application couldn't be saved just now. Please try again." }; }
  if (free) await announce(db, data as unknown as AppRow, false, opts.send ?? true);
  return { ok: true, code, status: free ? "new" : "unpaid" };
}

// ------------------------------------------------------------------ the family's status page

export type PublicApplication = {
  id: string; schoolId: string; school: string; slug: string | null; timezone: string; code: string; status: AdmissionStatus;
  child: string; className: string; feeKobo: number; paid: boolean; waived: boolean;
  test: { kind: TestKind; at: string; place: string | null; note: string | null } | null;
  decidedAt: string | null; decisionNote: string | null; admissionNo: string | null; billCode: string | null;
  documents: { id: string; label: string; name: string }[]; asked: string[]; documentsRemoved: boolean;
};

/** An application by its private code. Null when there's none, or the school no longer has admissions. */
export async function applicationByCode(db: Db, code: string): Promise<PublicApplication | null> {
  if (!APPLICATION_CODE.test(code)) return null;
  const { data } = await db.from("admission_applications").select(APP_COLS).eq("code", code).maybeSingle();
  const a = data as unknown as AppRow | null;
  if (!a || !(await schoolHas(db, a.school_id, "admissions"))) return null;
  const [school, settings, docs, bill] = await Promise.all([
    schoolOf(db, a.school_id), admissionSettings(db, a.school_id),
    db.from("admission_documents").select("id, label, name").eq("application_id", a.id).order("created_at"),
    a.bill_id ? db.from("fee_bills").select("code").eq("id", a.bill_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  return {
    id: a.id, schoolId: a.school_id, school: school.name, slug: school.slug, timezone: school.timezone, code: a.code, status: a.status,
    child: childName(a), className: a.class_name, feeKobo: Number(a.fee_kobo), paid: !!a.paid_at, waived: !!a.waived_by,
    test: a.test_kind && a.test_at ? { kind: a.test_kind, at: a.test_at, place: a.test_place, note: a.test_note } : null,
    decidedAt: a.decided_at, decisionNote: a.decision_note, admissionNo: a.status === "accepted" ? a.admission_no : null,
    billCode: (bill.data?.code as string | undefined) ?? null,
    documents: (docs.data ?? []) as { id: string; label: string; name: string }[], asked: settings.documents, documentsRemoved: !!a.documents_removed_at,
  };
}

const canChangeDocs = (s: AdmissionStatus) => s === "unpaid" || s === "new" || s === "test";

/** One document from the family (one file per upload). */
export async function addDocument(db: Db, code: string, label: string, file: File): Promise<Result> {
  const a = await applicationByCode(db, code);
  if (!a) return { ok: false, error: "This application wasn't found." };
  if (!canChangeDocs(a.status)) return { ok: false, error: "The school has decided on this application, so documents can't be added now." };
  if (a.documents.length >= MAX_DOCUMENTS) return { ok: false, error: `You can upload up to ${MAX_DOCUMENTS} documents.` };
  const name = label.trim().slice(0, 60);
  if (!name) return { ok: false, error: "Say what the document is." };
  const ext = documentExt(file.type);
  if (!ext) return { ok: false, error: "Upload a photo (JPG, PNG, WebP) or a PDF." };
  if (file.size === 0) return { ok: false, error: "That file is empty." };
  if (file.size > MAX_DOCUMENT_BYTES) return { ok: false, error: "That file is over 4 MB. Take a photo of it instead, or make the PDF smaller." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!documentLooksRight(file.type, bytes.subarray(0, 12))) return { ok: false, error: "That file doesn't look like a photo or a PDF." };
  const path = `${a.schoolId}/${a.id}/${randomUUID()}.${ext}`;
  const up = await db.storage.from(DOCS_BUCKET).upload(path, bytes, { contentType: file.type, upsert: false });
  if (up.error) { console.error("admission document upload", up.error.message); return { ok: false, error: "Couldn't upload the file. Try again." }; }
  const { error } = await db.from("admission_documents").insert({
    school_id: a.schoolId, application_id: a.id, label: name, path, name: safeFileName(file.name, ext), mime: file.type, size_bytes: file.size,
  });
  if (error) { await db.storage.from(DOCS_BUCKET).remove([path]); console.error("admission document insert", error.code); return { ok: false, error: "Couldn't save the file. Try again." }; }
  return { ok: true };
}

export async function removeDocument(db: Db, code: string, documentId: string): Promise<Result> {
  const a = await applicationByCode(db, code);
  if (!a) return { ok: false, error: "This application wasn't found." };
  if (!canChangeDocs(a.status)) return { ok: false, error: "The school has decided on this application." };
  const { data } = await db.from("admission_documents").delete().eq("id", documentId).eq("application_id", a.id).select("path").maybeSingle();
  if (!data) return { ok: false, error: "That document wasn't found." };
  await db.storage.from(DOCS_BUCKET).remove([data.path as string]);
  return { ok: true };
}

// ------------------------------------------------------------------ the form fee

export type PayDeps = { config?: () => OpayConfig | null; create?: typeof createCashier; query?: typeof queryCashier; send?: boolean };
export type PayStatus = "pending" | "paid" | "failed" | "cancelled" | "expired" | "unknown";

/** A pending form-fee payment and the OPay link to pay it. */
export async function startAdmissionPayment(db: Db, code: string, o: { clientIp?: string } = {}, deps: PayDeps = {}): Promise<Result<{ url: string; reference: string }>> {
  const cfg = (deps.config ?? opayConfig)();
  if (!cfg) return { ok: false, error: "Online payment isn't switched on yet. Please pay the form fee at the school office." };
  const a = await applicationByCode(db, code);
  if (!a) return { ok: false, error: "This application wasn't found." };
  if (a.paid) return { ok: false, error: "The form fee is already paid." };
  if (a.feeKobo <= 0) return { ok: false, error: "There's no form fee to pay." };
  if (await isSuspended(db, a.schoolId)) return { ok: false, error: PAUSED_MONEY };
  const reference = newAdmissionPaymentReference();
  const { data: row, error } = await db.from("admission_payments").insert({ school_id: a.schoolId, application_id: a.id, reference, amount_kobo: a.feeKobo }).select("id").single();
  if (error || !row) { console.error("admission payment insert", error?.code); return { ok: false, error: "Sorry, the payment couldn't be started just now. Please try again in a minute." }; }
  const back = `${SITE_URL}/apply/${a.code}?ref=${reference}`;
  const r = await (deps.create ?? createCashier)(cfg, {
    reference, amountNaira: a.feeKobo / 100, returnUrl: back, cancelUrl: back, callbackUrl: `${SITE_URL}/api/opay/callback`,
    description: `Application form fee, ${a.school}`.slice(0, 100), user: { id: a.id, name: "Applicant" }, clientIp: o.clientIp,
  });
  if (!r.ok) {
    await db.from("admission_payments").update({ status: "failed", provider_status: { error: r.error.slice(0, 200) } }).eq("id", row.id);
    return { ok: false, error: "Sorry, OPay didn't answer just now. Please try again in a few minutes." };
  }
  if (r.orderNo) await db.from("admission_payments").update({ provider_order: r.orderNo.slice(0, 100) }).eq("id", row.id);
  return { ok: true, url: r.url, reference };
}

/** How a form-fee payment stands, after asking OPay if it's still pending. Counts the money once when paid. */
export async function settleAdmissionPayment(db: Db, reference: string, deps: PayDeps = {}): Promise<{ status: PayStatus; code?: string }> {
  if (!ADM_PAY_REF.test(reference)) return { status: "unknown" };
  const { data } = await db.from("admission_payments").select("id, school_id, application_id, reference, amount_kobo, status, admission_applications(code)").eq("reference", reference).maybeSingle();
  if (!data) return { status: "unknown" };
  const code = (data.admission_applications as unknown as { code: string } | null)?.code;
  if (data.status !== "pending") return { status: data.status as PayStatus, code };
  const cfg = (deps.config ?? opayConfig)();
  if (!cfg) return { status: "pending", code };
  const s = await (deps.query ?? queryCashier)(cfg, reference);
  const now = new Date().toISOString();
  const seen = s ? { status: s.status, amount_naira: s.amountNaira, currency: s.currency, order: s.orderNo } : null;
  const amountKobo = Number(data.amount_kobo);

  if (opayPaid(s, reference, amountKobo / 100)) {
    const school = data.school_id as string;
    const [clearing, fees] = await Promise.all([ensureWallet(school, "clearing", {}, db), ensureWallet(school, "school_fees", {}, db)]);
    const posted = await post({
      school, reference: admissionLedgerReference(reference), kind: "admission_fee", lines: transfer(clearing, fees, amountKobo),
      description: "Application form fee paid online", meta: { admission_payment_id: data.id, opay_order: s!.orderNo },
    }, db);
    if (!posted.ok) throw new Error(`admission fee ledger: ${posted.reason}`); // a system wallet can't refuse: try again next sweep
    const { data: moved } = await db.from("admission_payments").update({
      status: "paid", paid_at: now, checked_at: now, ledger_transaction_id: posted.transaction_id, provider_order: s!.orderNo, provider_status: seen,
    }).eq("id", data.id).eq("status", "pending").select("id");
    if (moved?.length) {
      await db.from("audit_logs").insert({
        school_id: school, actor_id: null, action: "admissions.fee_paid", entity: "admission_payments", entity_id: data.id,
        details: { reference, amount_kobo: amountKobo, provider: "opay" },
      }).then(({ error }) => error && console.error("admission fee audit", error.code));
      const { data: app } = await db.from("admission_applications").update({ status: "new", paid_at: now })
        .eq("id", data.application_id).eq("status", "unpaid").select(APP_COLS).maybeSingle();
      if (app) await announce(db, app as unknown as AppRow, true, deps.send ?? true);
    }
    return { status: "paid", code };
  }
  if (s && (s.status === "FAIL" || s.status === "CLOSE")) {
    const status = s.status === "FAIL" ? "failed" : "cancelled";
    await db.from("admission_payments").update({ status, checked_at: now, provider_status: seen }).eq("id", data.id).eq("status", "pending");
    return { status, code };
  }
  await db.from("admission_payments").update({ checked_at: now }).eq("id", data.id).eq("status", "pending");
  return { status: "pending", code };
}

/** Every 2 minutes: pending form-fee payments are checked with OPay, and links nobody paid are expired. */
export async function sweepAdmissionPayments(db: Db, deps: PayDeps = {}, now = new Date()): Promise<{ checked: number; paid: number; expired: number }> {
  const out = { checked: 0, paid: 0, expired: 0 };
  if (!(deps.config ?? opayConfig)()) return out;
  const { data } = await db.from("admission_payments").select("reference, created_at").eq("status", "pending")
    .lt("created_at", new Date(now.getTime() - 60_000).toISOString()).order("checked_at", { ascending: true, nullsFirst: true }).limit(20);
  for (const t of data ?? []) {
    const r = await settleAdmissionPayment(db, t.reference as string, { ...deps, send: deps.send ?? false }).catch((e) => {
      console.error("admission fee sweep", (e as Error).message);
      return { status: "pending" as const };
    });
    out.checked++;
    if (r.status === "paid") out.paid++;
    else if (r.status === "pending" && now.getTime() - new Date(t.created_at as string).getTime() > ADM_PAYMENT_EXPIRE_MS) {
      await db.from("admission_payments").update({ status: "expired" }).eq("reference", t.reference).eq("status", "pending");
      out.expired++;
    }
  }
  return out;
}

// ------------------------------------------------------------------ the office

export type ApplicationListRow = {
  id: string; child: string; className: string; status: AdmissionStatus; parentName: string; createdAt: string; testAt: string | null; testKind: TestKind | null;
  waived: boolean; documents: number;
};
export type Show = "open" | "unpaid" | "accepted" | "declined";

export async function applicationList(db: Db, schoolId: string, show: Show): Promise<ApplicationListRow[]> {
  const statuses: AdmissionStatus[] = show === "open" ? ["new", "test"] : [show];
  const { data } = await db.from("admission_applications")
    .select("id, child_first, child_last, class_name, status, parent_name, created_at, test_at, test_kind, waived_by, admission_documents(count)")
    .eq("school_id", schoolId).in("status", statuses).order(show === "open" ? "created_at" : "updated_at", { ascending: show === "open" }).limit(500);
  return (data ?? []).map((r) => ({
    id: r.id as string, child: childName(r as { child_first: string; child_last: string }), className: r.class_name as string, status: r.status as AdmissionStatus,
    parentName: r.parent_name as string, createdAt: r.created_at as string, testAt: r.test_at as string | null, testKind: r.test_kind as TestKind | null,
    waived: !!r.waived_by, documents: Number((r.admission_documents as unknown as { count: number }[])?.[0]?.count ?? 0),
  }));
}

export async function applicationCounts(db: Db, schoolId: string): Promise<Record<Show, number>> {
  const n = async (statuses: AdmissionStatus[]) => {
    const { count } = await db.from("admission_applications").select("id", { count: "exact", head: true }).eq("school_id", schoolId).in("status", statuses);
    return count ?? 0;
  };
  const [open, unpaid, accepted, declined] = await Promise.all([n(["new", "test"]), n(["unpaid"]), n(["accepted"]), n(["declined"])]);
  return { open, unpaid, accepted, declined };
}

export type ApplicationDetail = AppRow & {
  documents: { id: string; label: string; name: string; mime: string; sizeBytes: number; url: string | null }[];
  payments: { reference: string; amountKobo: number; status: string; paidAt: string | null; createdAt: string }[];
  billCode: string | null;
};

/** One application for the office, with short-lived links to its documents. */
export async function applicationDetail(db: Db, schoolId: string, id: string): Promise<ApplicationDetail | null> {
  const { data } = await db.from("admission_applications").select(APP_COLS).eq("id", id).eq("school_id", schoolId).maybeSingle();
  const a = data as unknown as AppRow | null;
  if (!a) return null;
  const [docs, pays, bill] = await Promise.all([
    db.from("admission_documents").select("id, label, name, mime, size_bytes, path").eq("application_id", a.id).order("created_at"),
    db.from("admission_payments").select("reference, amount_kobo, status, paid_at, created_at").eq("application_id", a.id).order("created_at", { ascending: false }),
    a.bill_id ? db.from("fee_bills").select("code").eq("id", a.bill_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const documents = await Promise.all((docs.data ?? []).map(async (d) => {
    const path = d.path as string;
    const signed = path.startsWith(`${schoolId}/`) ? (await db.storage.from(DOCS_BUCKET).createSignedUrl(path, 600)).data?.signedUrl ?? null : null;
    return { id: d.id as string, label: d.label as string, name: d.name as string, mime: d.mime as string, sizeBytes: Number(d.size_bytes), url: signed };
  }));
  return {
    ...a, documents,
    payments: (pays.data ?? []).map((p) => ({ reference: p.reference as string, amountKobo: Number(p.amount_kobo), status: p.status as string, paidAt: p.paid_at as string | null, createdAt: p.created_at as string })),
    billCode: (bill.data?.code as string | undefined) ?? null,
  };
}

/** The office lets a family in without paying the form fee. */
export async function waiveFee(db: Db, schoolId: string, id: string, actor: string, opts: { send?: boolean } = {}): Promise<Result> {
  const { data } = await db.from("admission_applications").update({ status: "new", paid_at: new Date().toISOString(), waived_by: actor })
    .eq("id", id).eq("school_id", schoolId).eq("status", "unpaid").select(APP_COLS).maybeSingle();
  if (!data) return { ok: false, error: "This application isn't waiting for its form fee." };
  await announce(db, data as unknown as AppRow, false, opts.send ?? true);
  return { ok: true };
}

/** Lagos local date and time → an instant. (Nigeria keeps one offset all year.) */
export function lagosInstant(date: string, time: string): string {
  return new Date(`${date}T${time}:00+01:00`).toISOString();
}

export async function scheduleTest(db: Db, schoolId: string, id: string, o: { kind: TestKind; date: string; time: string; place: string; note: string | null }, opts: { send?: boolean } = {}): Promise<Result> {
  const at = lagosInstant(o.date, o.time);
  if (new Date(at).getTime() < Date.now() - 60 * 60_000) return { ok: false, error: "Choose a date and time that hasn't passed." };
  const { data } = await db.from("admission_applications").update({ status: "test", test_kind: o.kind, test_at: at, test_place: o.place, test_note: o.note })
    .eq("id", id).eq("school_id", schoolId).in("status", ["new", "test"]).select(APP_COLS).maybeSingle();
  if (!data) return { ok: false, error: "This application can't have a test or interview now." };
  const a = data as unknown as AppRow;
  const school = await schoolOf(db, schoolId);
  const m = { school: school.name, child: childName(a), kind: o.kind, when: testWhen(at, school.timezone), place: o.place, note: o.note };
  // A new time is a new message (the key carries the time).
  await queue(db, schoolId, [{ phone: a.parent_phone, type: "admission_test", message: testMessage(m), vars: testVars(m), dedupe_key: `admission_test:${a.id}:${at}` }], opts.send ?? true);
  return { ok: true };
}

export type AcceptResult = Result<{ studentId: string; admissionNo: string; billId: string | null }>;

/** Accepts: the student, the parent and their link, the first bill (if a term was chosen), then the offer message. */
export async function acceptApplication(db: Db, o: { schoolId: string; id: string; actor: string; classId: string; admissionNo: string | null; termId: string | null; note: string | null }, opts: { send?: boolean } = {}): Promise<AcceptResult> {
  const { data: own } = await db.from("admission_applications").select("id").eq("id", o.id).eq("school_id", o.schoolId).maybeSingle();
  if (!own) return { ok: false, error: "Application not found." };
  const { data, error } = await db.rpc("admissions_accept", {
    p_application: o.id, p_actor: o.actor, p_class: o.classId, p_admission_no: o.admissionNo, p_term: o.termId, p_note: o.note,
  });
  if (error) {
    const m = error.message ?? "";
    if (m.includes("not_open")) return { ok: false, error: "This application has already been decided, or its form fee isn't paid." };
    if (m.includes("number_taken")) return { ok: false, error: "That admission number is already used. Choose another, or leave it empty for the next one." };
    if (m.includes("class_missing")) return { ok: false, error: "Choose the class the child will join." };
    if (m.includes("term_missing")) return { ok: false, error: "That term wasn't found." };
    console.error("admissions_accept", error.code);
    return { ok: false, error: "Couldn't accept the application. Try again." };
  }
  const r = data as { student_id: string; guardian_id: string; admission_no: string; bill_id: string | null };
  const { data: app } = await db.from("admission_applications").select(APP_COLS).eq("id", o.id).single();
  const a = app as unknown as AppRow;
  const school = await schoolOf(db, o.schoolId);
  let billLink: string | null = null;
  if (r.bill_id) {
    const { data: b } = await db.from("fee_bills").select("code, total_kobo").eq("id", r.bill_id).maybeSingle();
    if (b && Number(b.total_kobo) > 0) billLink = payUrl(b.code as string);
  }
  const text = offerMessage({ school: school.name, child: childName(a), className: a.class_name, admissionNo: r.admission_no, billLink, portal: `${schoolBase(school.slug)}/parent/login`, note: o.note });
  await queue(db, o.schoolId, [{
    phone: a.parent_phone, guardian_id: r.guardian_id, student_id: r.student_id, type: "admission_decision", message: text,
    vars: decisionVars({ school: school.name, child: childName(a), text }), dedupe_key: `admission_decision:${a.id}`,
  }], opts.send ?? true);
  return { ok: true, studentId: r.student_id, admissionNo: r.admission_no, billId: r.bill_id };
}

export async function declineApplication(db: Db, schoolId: string, id: string, actor: string, note: string | null, opts: { send?: boolean } = {}): Promise<Result> {
  const { data } = await db.from("admission_applications").update({ status: "declined", decided_at: new Date().toISOString(), decided_by: actor, decision_note: note })
    .eq("id", id).eq("school_id", schoolId).in("status", ["new", "test"]).select(APP_COLS).maybeSingle();
  if (!data) return { ok: false, error: "This application has already been decided, or its form fee isn't paid." };
  const a = data as unknown as AppRow;
  const school = await schoolOf(db, schoolId);
  const text = declineMessage({ school: school.name, child: a.child_first, note });
  await queue(db, schoolId, [{ phone: a.parent_phone, type: "admission_decision", message: text, vars: decisionVars({ school: school.name, child: a.child_first, text }), dedupe_key: `admission_decision:${a.id}` }], opts.send ?? true);
  return { ok: true };
}

/** What the accept dialog offers: the classes, the terms with fees, and the next admission number. */
export async function acceptOptions(db: Db, schoolId: string) {
  const [classes, terms, settings] = await Promise.all([
    db.from("classes").select("id, name").eq("school_id", schoolId).order("name"),
    db.from("fee_terms").select("id, name, due_on").eq("school_id", schoolId).order("due_on", { ascending: false }).limit(6),
    admissionSettings(db, schoolId),
  ]);
  return {
    classes: (classes.data ?? []) as { id: string; name: string }[],
    terms: (terms.data ?? []) as { id: string; name: string; due_on: string }[],
    nextNumber: admissionNumber(settings.numberPrefix, settings.nextNumber),
  };
}

// ------------------------------------------------------------------ keeping only what's needed

/**
 * Nightly: applications nobody paid for in 7 days are deleted with their files; a declined family's documents go
 * after 6 months (the record of the decision stays). Accepted children's documents stay with the school.
 */
export async function cleanupAdmissions(db: Db, now = new Date(), only?: string[]): Promise<{ unpaid: number; documents: number }> {
  const out = { unpaid: 0, documents: 0 };
  const removeFiles = async (applicationIds: string[]) => {
    if (!applicationIds.length) return;
    const { data } = await db.from("admission_documents").select("path").in("application_id", applicationIds);
    const paths = (data ?? []).map((d) => d.path as string);
    for (let i = 0; i < paths.length; i += 100) await db.storage.from(DOCS_BUCKET).remove(paths.slice(i, i + 100));
    if (paths.length) await db.from("admission_documents").delete().in("application_id", applicationIds);
    out.documents += paths.length;
  };

  const unpaidBefore = new Date(now.getTime() - UNPAID_KEEP_DAYS * 86_400_000).toISOString();
  // `only`: these schools alone (the live tests use it so they never touch a real school).
  const apps = () => { const q = db.from("admission_applications").select("id"); return only ? q.in("school_id", only) : q; };
  const { data: unpaid } = await apps().eq("status", "unpaid").lt("created_at", unpaidBefore).limit(200);
  const recentPay = new Date(now.getTime() - ADM_PAYMENT_EXPIRE_MS).toISOString();
  const ids: string[] = [];
  for (const a of unpaid ?? []) {
    // A payment still being checked keeps the application until it's settled.
    const { count } = await db.from("admission_payments").select("id", { count: "exact", head: true }).eq("application_id", a.id).eq("status", "pending").gt("created_at", recentPay);
    if (!count) ids.push(a.id as string);
  }
  if (ids.length) {
    await removeFiles(ids);
    const { data: gone } = await db.from("admission_applications").delete().in("id", ids).eq("status", "unpaid").select("id");
    out.unpaid = gone?.length ?? 0;
  }

  const declinedBefore = new Date(now.getTime() - DECLINED_DOCS_KEEP_DAYS * 86_400_000).toISOString();
  const { data: declined } = await apps().eq("status", "declined").lt("decided_at", declinedBefore).is("documents_removed_at", null).limit(200);
  const dIds = (declined ?? []).map((d) => d.id as string);
  if (dIds.length) {
    await removeFiles(dIds);
    await db.from("admission_applications").update({ documents_removed_at: now.toISOString() }).in("id", dIds);
  }
  return out;
}

