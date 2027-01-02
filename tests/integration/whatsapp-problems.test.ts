/**
 * whatsapp_problems against a real Supabase project. Uses a made-up error code (deleted afterwards), and puts the
 * real "last delivered" row back exactly as it was.
 *   RUN_RLS_TESTS=1 npm run test:rls -- tests/integration/whatsapp-problems.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!service;
const CODE = "99999901";
let db: SupabaseClient;
let savedDelivered: Record<string, unknown> | null = null;

const fail = () => db.rpc("record_whatsapp_status", { p_code: CODE, p_title: "Test problem", p_details: "Test only", p_link: "https://business.facebook.com/billing_hub/accounts" });
const row = async () => (await db.from("whatsapp_problems").select("count, first_seen, last_seen, link").eq("code", CODE).single()).data!;

describe.skipIf(!enabled)("whatsapp problems", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    savedDelivered = (await db.from("whatsapp_problems").select("*").eq("code", "_delivered").maybeSingle()).data;
  });
  afterAll(async () => {
    await db.from("whatsapp_problems").delete().eq("code", CODE);
    if (savedDelivered) await db.from("whatsapp_problems").update(savedDelivered).eq("code", "_delivered");
    else await db.from("whatsapp_problems").delete().eq("code", "_delivered");
  });

  it("the same problem twice counts 2, with Meta's link", async () => {
    expect((await fail()).error).toBeNull();
    expect((await fail()).error).toBeNull();
    expect(await row()).toMatchObject({ count: 2, link: "https://business.facebook.com/billing_hub/accounts" });
  });

  it("after a delivered message, the same problem starts counting again", async () => {
    await new Promise((r) => setTimeout(r, 1100));
    expect((await db.rpc("record_whatsapp_status", { p_code: null, p_title: null, p_details: null, p_link: null })).error).toBeNull();
    const before = await row();
    await new Promise((r) => setTimeout(r, 1100));
    await fail();
    const after = await row();
    expect(after.count).toBe(1);
    expect(Date.parse(after.first_seen)).toBeGreaterThan(Date.parse(before.first_seen));
  });

  it("a link that isn't Meta's is refused", async () => {
    expect((await db.rpc("record_whatsapp_status", { p_code: CODE, p_title: "x", p_details: null, p_link: "https://evil.example.com" })).error).not.toBeNull();
  });

  it("someone not signed in can't read problems or record them", async () => {
    const anon = createClient(url!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", { auth: { persistSession: false } });
    expect((await anon.from("whatsapp_problems").select("code")).data ?? []).toEqual([]);
    expect((await anon.rpc("record_whatsapp_status", { p_code: CODE, p_title: "x", p_details: null, p_link: null })).error).not.toBeNull();
  });
});
