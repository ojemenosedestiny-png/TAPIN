/**
 * Wallet ledger against a real Supabase project (two throwaway schools, cleaned up).
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/wallet.test.ts
 * No real money and no messages: this only exercises the ledger functions and access rules.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { audit, available, complete, ensureWallet, fail, post, reverse, transfer } from "@/lib/wallet";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `wallet-test-${Date.now()}`;
const password = `T3st-${randomUUID()}`;
const ref = (s: string) => `${tag}-${s}`;
const ids: Record<string, string> = {};
const authUserIds: string[] = [];
let db: SupabaseClient;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}

async function adminOf(school: string, key: string) {
  const email = `${tag}-admin-${key}@example.com`.toLowerCase();
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("createUser failed");
  authUserIds.push(data.user.id);
  const { error: e2 } = await db.from("users").insert({ id: data.user.id, school_id: school, name: email, email, role: "school_admin" });
  if (e2) throw e2;
  const c = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: e3 } = await c.auth.signInWithPassword({ email, password });
  if (e3) throw e3;
  return c;
}

describe.skipIf(!enabled)("wallet ledger", () => {
  let adminA: SupabaseClient;

  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.schoolA = await ins("schools", { name: `${tag} A` });
    ids.schoolB = await ins("schools", { name: `${tag} B` });
    ids.ada = await ins("students", { school_id: ids.schoolA, admission_no: "W-1", first_name: "Ada", last_name: "Obi" });
    ids.bola = await ins("students", { school_id: ids.schoolB, admission_no: "W-2", first_name: "Bola", last_name: "Ade" });
    ids.clearingA = await ensureWallet(ids.schoolA, "clearing", {}, db);
    ids.adaW = await ensureWallet(ids.schoolA, "student", { studentId: ids.ada }, db);
    ids.shopA = await ins("vendors", { school_id: ids.schoolA, name: "Tuck shop" });
    ids.vendorA = await ensureWallet(ids.schoolA, "vendor", { vendorId: ids.shopA }, db);
    ids.clearingB = await ensureWallet(ids.schoolB, "clearing", {}, db);
    ids.bolaW = await ensureWallet(ids.schoolB, "student", { studentId: ids.bola }, db);
    adminA = await adminOf(ids.schoolA, "a");
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    await db.from("schools").delete().in("id", [ids.schoolA, ids.schoolB].filter(Boolean));
    for (const id of authUserIds) await db.auth.admin.deleteUser(id);
  });

  it("the same top-up webhook delivered many times at once credits the wallet once", async () => {
    const lines = transfer(ids.clearingA, ids.adaW, 100_000); // ₦1,000
    const results = await Promise.all(Array.from({ length: 8 }, () =>
      post({ school: ids.schoolA, reference: ref("opay-1"), kind: "topup", lines }, db)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
    expect(await available(ids.adaW, db)).toBe(100_000);
  });

  it("taps at the same moment can never spend more than the balance", async () => {
    // ₦1,000 in the wallet, twelve ₦300 purchases at once: exactly three can go through.
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      post({ school: ids.schoolA, reference: ref(`sale-${i}`), kind: "purchase", lines: transfer(ids.adaW, ids.vendorA, 30_000) }, db)));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "insufficient_funds")).toBe(true);
    expect(await available(ids.adaW, db)).toBe(10_000);
    expect(await available(ids.vendorA, db)).toBe(90_000);
  });

  it("a pending payout holds the money; fail releases it, complete moves it", async () => {
    const p1 = await post({ school: ids.schoolA, reference: ref("payout-1"), kind: "payout", status: "pending", lines: transfer(ids.vendorA, ids.clearingA, 50_000) }, db);
    expect(p1).toMatchObject({ ok: true, status: "pending" });
    expect(await available(ids.vendorA, db)).toBe(40_000);
    const p2 = await post({ school: ids.schoolA, reference: ref("payout-2"), kind: "payout", status: "pending", lines: transfer(ids.vendorA, ids.clearingA, 50_000) }, db);
    expect(p2).toMatchObject({ ok: false, reason: "insufficient_funds" });
    if (!p1.ok) throw new Error("payout not posted");
    expect(await fail(p1.transaction_id, "bank rejected", db)).toMatchObject({ ok: true, status: "failed" });
    expect(await available(ids.vendorA, db)).toBe(90_000);

    const p3 = await post({ school: ids.schoolA, reference: ref("payout-3"), kind: "payout", status: "pending", lines: transfer(ids.vendorA, ids.clearingA, 50_000) }, db);
    if (!p3.ok) throw new Error("payout not posted");
    expect(await complete(p3.transaction_id, db)).toMatchObject({ ok: true, status: "completed" });
    expect(await complete(p3.transaction_id, db)).toMatchObject({ ok: true, duplicate: true });
    expect(await available(ids.vendorA, db)).toBe(40_000);
  });

  it("a refund reverses a sale once, and never pushes a wallet below zero", async () => {
    const sale = await post({ school: ids.schoolA, reference: ref("sale-r"), kind: "purchase", lines: transfer(ids.adaW, ids.vendorA, 5_000) }, db);
    if (!sale.ok) throw new Error("sale not posted");
    const before = await available(ids.adaW, db);
    expect(await reverse(sale.transaction_id, ref("refund-r"), {}, db)).toMatchObject({ ok: true, duplicate: false });
    expect(await available(ids.adaW, db)).toBe(before + 5_000);
    expect(await reverse(sale.transaction_id, ref("refund-r"), {}, db)).toMatchObject({ ok: true, duplicate: true });
    expect(await reverse(sale.transaction_id, ref("refund-r2"), {}, db)).toMatchObject({ ok: false, reason: "already_reversed" });

    // The top-up has been spent, so reversing it would overdraw the child's wallet.
    const { data: topup } = await db.from("ledger_transactions").select("id").eq("reference", ref("opay-1")).single();
    expect(await reverse(topup!.id, ref("chargeback"), {}, db)).toMatchObject({ ok: false, reason: "insufficient_funds" });
  });

  it("refuses bad input and wallets from another school", async () => {
    await expect(post({ school: ids.schoolA, reference: ref("x1"), kind: "purchase", lines: transfer(ids.bolaW, ids.vendorA, 100) }, db)).rejects.toThrow();
    await expect(post({ school: ids.schoolA, reference: ref("x2"), kind: "purchase", lines: [
      { wallet_id: ids.adaW, direction: "debit", amount_kobo: 100 }, { wallet_id: ids.vendorA, direction: "credit", amount_kobo: 90 },
    ] }, db)).rejects.toThrow();
    await expect(ensureWallet(ids.schoolA, "student", { studentId: ids.bola }, db)).rejects.toThrow();
  });

  it("the books add up: everything sums to zero and stored balances match the entries", async () => {
    for (const s of [ids.schoolA, ids.schoolB]) {
      expect(await audit(s, db)).toMatchObject({ ledger_sum_kobo: 0, unbalanced: 0, wallet_mismatches: 0 });
    }
  });

  it("the ledger can't be changed directly, even by the server", async () => {
    const { error: e1 } = await db.from("wallets").update({ balance_kobo: 999_999 }).eq("id", ids.adaW);
    expect(e1).not.toBeNull();
    const { error: e2 } = await db.from("ledger_entries").delete().eq("school_id", ids.schoolA);
    expect(e2).not.toBeNull();
    const { error: e3 } = await db.from("ledger_transactions").insert({ school_id: ids.schoolA, reference: ref("forged"), kind: "topup", status: "completed", amount_kobo: 1 });
    expect(e3).not.toBeNull();
    expect(await available(ids.adaW, db)).not.toBe(999_999);
  });

  it("a school admin sees only their own school's wallets and can't move money", async () => {
    const { data: wallets } = await adminA.from("wallets").select("id, school_id");
    expect(wallets!.length).toBeGreaterThan(0);
    expect(wallets!.every((w) => w.school_id === ids.schoolA)).toBe(true);
    const { data: other } = await adminA.from("ledger_transactions").select("id").eq("school_id", ids.schoolB);
    expect(other).toEqual([]);
    const { error: rpc } = await adminA.rpc("ledger_post", {
      p_school: ids.schoolA, p_reference: ref("from-browser"), p_kind: "topup",
      p_lines: transfer(ids.clearingA, ids.adaW, 1_000_000),
    });
    expect(rpc).not.toBeNull();
    const { error: upd } = await adminA.from("wallets").update({ status: "active" }).eq("id", ids.adaW);
    const { data: after } = await db.from("wallets").select("balance_kobo").eq("id", ids.adaW).single();
    expect(upd !== null || Number(after!.balance_kobo) < 1_000_000).toBe(true);
  });

  it("someone not signed in sees nothing", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { data } = await anon.from("wallets").select("id");
    expect(data ?? []).toEqual([]);
    const { error } = await anon.rpc("ledger_audit", { p_school: ids.schoolA });
    expect(error).not.toBeNull();
  });
});
