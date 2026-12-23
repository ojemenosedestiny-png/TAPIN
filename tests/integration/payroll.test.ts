/**
 * Step 8 part D, payroll and expenses, against the real database: two throwaway schools, deleted after.
 * Nothing is sent to anyone (messages are only queued, to made-up numbers, and deleted with the schools).
 * Bank numbers are encrypted with a key made up for this run only.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/payroll.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes, randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;
const tag = `payroll-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const month = `${new Date().toISOString().slice(0, 7)}-01`;

let db: SupabaseClient;
let ps: typeof import("@/lib/payroll-server");
let pay: typeof import("@/lib/payouts-server");
const ids: Record<string, string> = {};
const logins: string[] = [];
const clients: Record<string, SupabaseClient> = {};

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
const rows = async (key: string, table: string, col = "id") => ((await clients[key]!.from(table).select(col)).data ?? []) as unknown as Record<string, unknown>[];
const count = async (key: string, table: string) => (await rows(key, table)).length;

describe.skipIf(!enabled)("payroll and expenses", () => {
  beforeAll(async () => {
    process.env.BANK_DATA_KEY = randomBytes(32).toString("base64");
    ps = await import("@/lib/payroll-server");
    pay = await import("@/lib/payouts-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "premium", timezone: "Africa/Lagos" });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium", timezone: "Africa/Lagos" });
    ids.ada = await ins("staff", { school_id: ids.A, name: "Ada Teacher", phone: "+2348000000301" });
    ids.bayo = await ins("staff", { school_id: ids.A, name: "Bayo Driver", phone: "+2348000000302" });
    ids.chidi = await ins("staff", { school_id: ids.B, name: "Chidi B", phone: "+2348000000303" });
    await login("director", { role: "director", school_id: ids.A });
    await login("accountant", { role: "accountant", school_id: ids.A });
    await login("admin", { role: "school_admin", school_id: ids.A });
    await login("teacher", { role: "teacher", school_id: ids.A, staff_id: ids.ada });
    await login("directorB", { role: "director", school_id: ids.B });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const id of [ids.A, ids.B]) if (id) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("pay set-up, a run, approval by the Director only, and locks", async () => {
    const { data: housing } = await db.from("pay_components").insert({ school_id: ids.A, name: "Housing", kind: "allowance", calc: "percent", default_bps: 2000 }).select("id").single();
    await db.from("pay_components").insert({ school_id: ids.A, name: "Tax", kind: "deduction", calc: "fixed", default_kobo: 500_000 });
    expect(await ps.saveStaffPay(db, { schoolId: ids.A!, staffId: ids.ada!, actor: ids.accountant!, basic: 10_000_000, items: {}, method: "bank", onPayroll: true })).toBe(true);
    expect(await ps.saveStaffPay(db, { schoolId: ids.A!, staffId: ids.bayo!, actor: ids.accountant!, basic: 6_000_000, items: { [housing!.id]: 0 }, method: "cash", onPayroll: true })).toBe(true);
    // Another school's staff can't be paid by this one.
    expect(await ps.saveStaffPay(db, { schoolId: ids.A!, staffId: ids.chidi!, actor: ids.accountant!, basic: 1, items: {}, method: "cash", onPayroll: true })).toBe(false);

    const started = await ps.startRun(db, { schoolId: ids.A!, month, actor: ids.accountant! });
    expect(started.ok).toBe(true);
    ids.run = started.ok ? started.id : "";
    expect((await ps.startRun(db, { schoolId: ids.A!, month, actor: ids.accountant! })).ok).toBe(false);
    let run = (await ps.runIn(db, ids.A!, ids.run!))!;
    expect(run).toMatchObject({ status: "draft", staff_count: 2, gross_kobo: 18_000_000, deductions_kobo: 1_000_000, net_kobo: 17_000_000 });

    // Ada is paid by bank but has no account yet: submitting is refused until she has one.
    const noBank = await ps.submitRun(db, { schoolId: ids.A!, run, actor: ids.accountant!, schoolName: "A" });
    expect(noBank.ok).toBe(false);
    const saved = await pay.saveBankAccount(db, { schoolId: ids.A!, owner: "staff", staffId: ids.ada!, bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", accountName: "Ada Teacher", addedBy: ids.accountant! });
    expect(saved.ok).toBe(true);
    expect((await ps.refreshRun(db, ids.A!, run)).ok).toBe(true);

    const lines = await ps.runLines(db, ids.run!);
    const adaLine = lines.find((l) => l.staff_id === ids.ada)!;
    expect(adaLine.account_last4).toBe("6789");
    expect(JSON.stringify(lines)).not.toContain("0123456789");
    expect((await ps.setAdjustments(db, ids.A!, adaLine.id, { add: { label: "Overtime", kind: "bonus", kobo: 300_000 } })).ok).toBe(true);
    run = (await ps.runIn(db, ids.A!, ids.run!))!;
    expect(run.net_kobo).toBe(17_300_000);

    expect((await ps.submitRun(db, { schoolId: ids.A!, run, actor: ids.accountant!, schoolName: "A" })).ok).toBe(true);
    run = (await ps.runIn(db, ids.A!, ids.run!))!;
    expect((await ps.setAdjustments(db, ids.A!, adaLine.id, { add: { label: "More", kind: "bonus", kobo: 1 } })).ok).toBe(false);
    // The database refuses approval by anyone but the school's Director.
    expect((await ps.decideRun(db, { run, actor: ids.accountant!, action: "approve" })).ok).toBe(false);
    expect((await ps.decideRun(db, { run, actor: ids.directorB!, action: "approve" })).ok).toBe(false);
    expect((await ps.decideRun(db, { run, actor: ids.director!, action: "approve" })).ok).toBe(true);
    run = (await ps.runIn(db, ids.A!, ids.run!))!;
    expect(run.status).toBe("approved");
  });

  it("the bank file has full numbers; nothing else does", async () => {
    const run = (await ps.runIn(db, ids.A!, ids.run!))!;
    const file = await ps.bankFile(db, { schoolId: ids.A!, run, schoolName: "A" });
    expect(file.ok && file.rows).toBe(1);
    // The browser can't read the encrypted number, even the Director.
    const { data, error } = await clients.director!.from("bank_accounts").select("account_number_enc").eq("owner", "staff");
    expect(error).toBeTruthy();
    expect(data).toBeNull();
    // The Director sees the bank and last 4 digits; a school admin doesn't (pay is private by default).
    expect((await clients.director!.from("bank_accounts").select("account_last4").eq("owner", "staff")).data).toEqual([{ account_last4: "6789" }]);
    expect((await clients.admin!.from("bank_accounts").select("account_last4").eq("owner", "staff")).data).toEqual([]);
  });

  it("walls, roles, and module off", async () => {
    expect(await count("director", "payroll_lines")).toBe(2);
    expect(await count("accountant", "payroll_lines")).toBe(2);
    expect(await count("admin", "payroll_lines")).toBe(0);
    expect(await count("admin", "staff_pay")).toBe(0);
    const own = await rows("teacher", "payroll_lines", "staff_id");
    expect(own.map((r) => r.staff_id)).toEqual([ids.ada]);
    expect(await count("teacher", "payroll_runs")).toBe(0);
    expect(await count("directorB", "payroll_lines")).toBe(0);
    expect(await count("directorB", "staff_pay")).toBe(0);
    // No writes from the browser.
    const { data: changed } = await clients.director!.from("payroll_runs").update({ status: "paid" }).eq("id", ids.run!).select("id");
    expect(changed ?? []).toEqual([]);
    // Module off hides everything.
    await db.from("school_modules").upsert({ school_id: ids.A, module: "payroll", enabled: false });
    expect(await count("director", "payroll_lines")).toBe(0);
    expect(await count("teacher", "payroll_lines")).toBe(0);
    await db.from("school_modules").delete().eq("school_id", ids.A!).eq("module", "payroll");
    expect(await count("director", "payroll_lines")).toBe(2);
  });

  it("payslip links open only their own payslip and expire", async () => {
    const run = (await ps.runIn(db, ids.A!, ids.run!))!;
    const sent = await ps.sendPayslips(db, { schoolId: ids.A!, run, schoolName: "A" });
    expect(sent.ok && sent.queued).toBe(2);
    const again = await ps.sendPayslips(db, { schoolId: ids.A!, run, schoolName: "A" });
    expect(again.ok && again.queued).toBe(0);
    const { data: msgs } = await db.from("sms_logs").select("phone, message").eq("school_id", ids.A!).eq("type", "payslip");
    expect(msgs).toHaveLength(2);
    // Each message names only its own person's pay.
    const toAda = msgs!.find((m) => m.phone.endsWith("301"))!;
    expect(toAda.message).toContain("₦");
    expect(toAda.message).not.toContain("Bayo");
    const token = /\/payslip\/([A-Za-z0-9_-]+)/.exec(toAda.message)![1]!;
    const opened = await ps.payslipByToken(db, token);
    expect(opened.ok && opened.view.line.staff_id).toBe(ids.ada);
    expect((await ps.payslipByToken(db, token.slice(0, -2) + "zz")).ok).toBe(false);
    await db.from("payslip_links").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("token_hash", ps.hashPayslipToken(token));
    const expired = await ps.payslipByToken(db, token);
    expect(!expired.ok && expired.why).toBe("expired");
    // Nobody reads the links from the browser.
    const { error } = await clients.director!.from("payslip_links").select("id");
    expect(error).toBeTruthy();
  });

  it("expenses: own requests, approval limits, walls", async () => {
    const mine = await ps.createExpense(db, { schoolId: ids.A!, actor: ids.teacher!, staffId: ids.ada!, spentOn: month, category: "Stationery", amount: 500_000, description: "Markers", receipt: null });
    const big = await ps.createExpense(db, { schoolId: ids.A!, actor: ids.accountant!, staffId: null, spentOn: month, category: "Repairs and maintenance", amount: 8_000_000, description: "Generator", receipt: null });
    expect(mine.ok && big.ok).toBe(true);
    await ps.createExpense(db, { schoolId: ids.B!, actor: ids.directorB!, staffId: null, spentOn: month, category: "Other", amount: 100, description: "B thing", receipt: null });
    expect(await count("teacher", "expenses")).toBe(1);
    expect(await count("director", "expenses")).toBe(2);
    expect(await count("directorB", "expenses")).toBe(1);
    const e1 = (await ps.expenseIn(db, ids.A!, mine.ok ? mine.id : ""))!;
    const e2 = (await ps.expenseIn(db, ids.A!, big.ok ? big.id : ""))!;
    // No limit set: the Accountant can't approve alone; with a limit, only small ones.
    expect((await ps.decideExpense(db, { expense: e1, actor: ids.accountant!, approve: true, note: null })).ok).toBe(false);
    await ps.savePaySettings(db, ids.A!, ids.director!, { accountant_limit_kobo: 1_000_000 });
    expect((await ps.decideExpense(db, { expense: e1, actor: ids.accountant!, approve: true, note: null })).ok).toBe(true);
    expect((await ps.decideExpense(db, { expense: e2, actor: ids.accountant!, approve: true, note: null })).ok).toBe(false);
    expect((await ps.decideExpense(db, { expense: e2, actor: ids.director!, approve: true, note: "OK" })).ok).toBe(true);
    const paid = await ps.payExpense(db, { expense: (await ps.expenseIn(db, ids.A!, e2.id))!, actor: ids.accountant!, method: "transfer" });
    expect(paid.ok).toBe(true);
    expect((await ps.expenses(db, ids.A!, { status: ["paid"] })).map((e) => e.id)).toEqual([e2.id]);
  });
});
