/**
 * Tuck-shop till and parent controls against a real Supabase project (throwaway school, cleaned up).
 * No real money and nothing is sent: alerts are only queued.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/pos.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const PHONE = `+234700009${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const ADA_UID = `04${Math.random().toString(16).slice(2, 14).toUpperCase().padEnd(12, "0")}`;
const ids: Record<string, string> = {};
const tokens = { till: generateDeviceToken(), gate: generateDeviceToken() };
let db: SupabaseClient;
let pos: typeof import("@/lib/pos-server");
let wallet: typeof import("@/lib/wallet");
let answer: typeof import("@/lib/whatsapp-assistant-server").answer;
let authenticateKiosk: typeof import("@/lib/kiosk-auth").authenticateKiosk;
let n = 0;
const clientId = () => `test-${Date.now()}-${++n}`;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const sale = (items: { product_id: string; qty: number }[], o: { client?: string; uid?: string; offline?: boolean } = {}) =>
  pos.sell(db, ids.till, { uid: o.uid ?? ADA_UID, items, clientId: o.client ?? clientId(), soldAt: new Date().toISOString(), offline: !!o.offline }, ids.school);
const balance = async () => Number((await db.from("wallets").select("balance_kobo").eq("kind", "student").eq("student_id", ids.ada).single()).data?.balance_kobo);

describe.skipIf(!enabled)("tuck-shop till", () => {
  beforeAll(async () => {
    pos = await import("@/lib/pos-server");
    wallet = await import("@/lib/wallet");
    ({ answer } = await import("@/lib/whatsapp-assistant-server"));
    ({ authenticateKiosk } = await import("@/lib/kiosk-auth"));
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `pos-test-${Date.now()}` });
    await db.from("school_features").insert({ school_id: ids.school, feature: "wallet", enabled: true });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "P-1", first_name: "Ada", last_name: "Obi" });
    ids.guardian = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids.ada, guardian_id: ids.guardian });
    await ins("cards", { school_id: ids.school, uid: ADA_UID, holder_type: "student", holder_id: ids.ada });
    ids.vendor = await ins("vendors", { school_id: ids.school, name: "Tuck shop" });
    ids.till = await ins("devices", { school_id: ids.school, name: "Till", token_hash: hashDeviceToken(tokens.till), vendor_id: ids.vendor });
    ids.gate = await ins("devices", { school_id: ids.school, name: "Gate", token_hash: hashDeviceToken(tokens.gate) });
    ids.pie = await ins("products", { school_id: ids.school, vendor_id: ids.vendor, name: "Meat pie", price_kobo: 30_000, category: "snacks" });
    ids.coke = await ins("products", { school_id: ids.school, vendor_id: ids.vendor, name: "Coke", price_kobo: 20_000, category: "fizzy_drinks" });
    // ₦1,000 in Ada's wallet.
    const clearing = await wallet.ensureWallet(ids.school, "clearing", {}, db);
    const ada = await wallet.ensureWallet(ids.school, "student", { studentId: ids.ada }, db);
    await wallet.post({ school: ids.school, reference: `pos-test-topup-${ids.school}`, kind: "topup", lines: wallet.transfer(clearing, ada, 100_000) }, db);
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  });

  it("a sale decides in under 2 seconds and shows who it is", async () => {
    const t = Date.now();
    const r = await sale([{ product_id: ids.pie!, qty: 1 }]);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(r).toMatchObject({ ok: true, status: "approved", total_kobo: 30_000, balance_kobo: 70_000 });
    expect(r.student).toMatchObject({ first_name: "Ada", last_name: "Obi" });
  });

  it("taps at the same moment can never spend more than the balance", async () => {
    // ₦700 left, twelve ₦300 pies at once: exactly two can go through.
    const results = await Promise.all(Array.from({ length: 12 }, () => sale([{ product_id: ids.pie!, qty: 1 }])));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => !r.ok).every((r) => r.reason === "insufficient_funds")).toBe(true);
    expect(await balance()).toBe(10_000);
  });

  it("the same sale sent twice is charged once", async () => {
    await wallet.post({ school: ids.school, reference: `pos-test-topup2-${ids.school}`, kind: "topup",
      lines: wallet.transfer(await wallet.ensureWallet(ids.school, "clearing", {}, db), await wallet.ensureWallet(ids.school, "student", { studentId: ids.ada }, db), 90_000) }, db);
    const client = clientId();
    const [a, b] = await Promise.all([sale([{ product_id: ids.coke!, qty: 1 }], { client }), sale([{ product_id: ids.coke!, qty: 1 }], { client })]);
    expect(a.sale_id).toBe(b.sale_id);
    expect(await balance()).toBe(80_000);
  });

  it("queues the parent's purchase alert once, and a low-balance alert when it drops below their amount", async () => {
    await db.from("spending_rules").insert({ student_id: ids.ada, school_id: ids.school, low_balance_kobo: 70_000 });
    const r = await sale([{ product_id: ids.coke!, qty: 1 }]); // ₦800 → ₦600
    expect(r.low_balance_crossed).toBe(true);
    expect(await pos.queueSaleAlerts(db, r)).toBe(2);
    expect(await pos.queueSaleAlerts(db, r)).toBe(0); // a retry adds nothing
    const { data } = await db.from("sms_logs").select("type, phone, message").eq("student_id", ids.ada);
    expect([...(data ?? [])].sort((x, y) => String(x.type).localeCompare(String(y.type)))).toEqual([
      { type: "low_balance", phone: PHONE, message: "Ada Obi's TapIn wallet is down to ₦600. Reply 9 to top up." },
      { type: "purchase", phone: PHONE, message: "Ada Obi bought Coke at Tuck shop (₦200). Wallet balance: ₦600." },
    ]);
  });

  it("a blocked item is refused at the till", async () => {
    await db.from("spending_rules").update({ blocked_categories: ["fizzy_drinks"] }).eq("student_id", ids.ada);
    const r = await sale([{ product_id: ids.pie!, qty: 1 }, { product_id: ids.coke!, qty: 1 }]);
    expect(r).toMatchObject({ ok: false, reason: "item_blocked", blocked_item: "Coke" });
    expect(await balance()).toBe(60_000);
  });

  it("LOST on WhatsApp freezes the card at once; FOUND unfreezes it", async () => {
    const lost = await answer(db, PHONE, "LOST");
    expect(lost.reply).toMatch(/^Done\. Ada's card is frozen/);
    expect((await sale([{ product_id: ids.pie!, qty: 1 }])).reason).toBe("card_frozen");
    const { data: n } = await db.from("notifications").select("message").eq("school_id", ids.school).eq("kind", "wallet");
    expect(n?.[0]?.message).toContain("reported Ada Obi's card lost");
    expect((await answer(db, PHONE, "FOUND")).reply).toBe("Ada's card works at the tuck shop again.");
    expect((await sale([{ product_id: ids.pie!, qty: 1 }])).ok).toBe(true);
  });

  it("a till can't act as a gate kiosk, and a gate kiosk can't sell", async () => {
    const req = (token: string) => new NextRequest("http://localhost/api/x", { headers: { authorization: `Bearer ${token}` } });
    expect(await authenticateKiosk(req(tokens.till))).toMatchObject({ ok: false, status: 403 });
    expect(await authenticateKiosk(req(tokens.gate), { till: true })).toMatchObject({ ok: false, status: 403 });
    expect(await authenticateKiosk(req(tokens.till), { till: true })).toMatchObject({ ok: true });
    await expect(pos.sell(db, ids.gate!, { uid: ADA_UID, items: [{ product_id: ids.pie!, qty: 1 }], clientId: clientId(), soldAt: new Date().toISOString(), offline: false }))
      .rejects.toThrow(/not a till/);
  });

  it("the browser can't read sales or write anything", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("sales").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await anon.from("products").insert({ school_id: ids.school, vendor_id: ids.vendor, name: "x", price_kobo: 1 })).error).not.toBeNull();
    expect((await anon.rpc("pos_sale", { p_device: ids.till, p_card_uid: ADA_UID, p_items: [], p_client_id: clientId(), p_sold_at: new Date().toISOString() })).error).not.toBeNull();
  });

  it("the till's start-up list has first names and the parent's blocks, never balances", async () => {
    const { GET } = await import("@/app/api/pos/route");
    const get = (token: string, etag?: string) => GET(new NextRequest("http://localhost/api/pos", { headers: { authorization: `Bearer ${token}`, ...(etag ? { "if-none-match": etag } : {}) } }));
    const res = await get(tokens.till);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.vendor).toEqual({ name: "Tuck shop", open: true });
    expect(body.products.map((p: { name: string }) => p.name).sort()).toEqual(["Coke", "Meat pie"]);
    const ada = body.cards.find((c: { uid: string }) => c.uid === ADA_UID);
    expect(ada).toEqual({ uid: ADA_UID, first: "Ada", frozen: false, blockedCategories: ["fizzy_drinks"], blockedProducts: [] });
    expect(JSON.stringify(body)).not.toMatch(/balance|Obi|phone/i);
    expect((await get(tokens.till, res.headers.get("etag")!)).status).toBe(304);
    expect((await get(tokens.gate)).status).toBe(403);
  });

  it("offline sales may go below zero only as far as the offline limit; past it they're recorded unpaid", async () => {
    await db.from("wallet_settings").upsert({ school_id: ids.school, offline_limit_kobo: 50_000 }, { onConflict: "school_id" });
    const bolaUid = `04${Math.random().toString(16).slice(2, 14).toUpperCase().padEnd(12, "1")}`;
    ids.bola = await ins("students", { school_id: ids.school, admission_no: "P-2", first_name: "Bola", last_name: "Ade" });
    await ins("cards", { school_id: ids.school, uid: bolaUid, holder_type: "student", holder_id: ids.bola });
    const first = await sale([{ product_id: ids.pie!, qty: 1 }], { uid: bolaUid, offline: true });
    expect(first).toMatchObject({ ok: true, status: "approved", balance_kobo: -30_000 });
    const second = await sale([{ product_id: ids.pie!, qty: 1 }], { uid: bolaUid, offline: true });
    expect(second).toMatchObject({ ok: false, status: "unpaid" });
    const { data: w } = await db.from("wallets").select("balance_kobo").eq("kind", "student").eq("student_id", ids.bola).single();
    expect(Number(w?.balance_kobo)).toBe(-30_000);
  });

  it("the books still balance", async () => {
    expect(await wallet.audit(ids.school, db)).toMatchObject({ ledger_sum_kobo: 0, unbalanced: 0, wallet_mismatches: 0 });
  });
});
