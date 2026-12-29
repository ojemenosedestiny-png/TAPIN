/**
 * app_errors against a real Supabase project. Its own test rows only, deleted afterwards.
 *   RUN_RLS_TESTS=1 npm run test:rls -- tests/integration/app-errors.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!service;
let db: SupabaseClient;
const fp = `background|integration-test|Test error ${Date.now()}`;
const record = () => db.rpc("record_app_error", { p_fingerprint: fp, p_source: "background", p_route: "integration-test", p_method: null, p_message: "Test error", p_stack: null });

describe.skipIf(!enabled)("app errors", () => {
  beforeAll(() => { db = createClient(url!, service!, { auth: { persistSession: false } }); });
  afterAll(async () => { await db.from("app_errors").delete().eq("fingerprint", fp); });

  it("a repeat adds to the count of the same row, with a short ref", async () => {
    expect((await record()).error).toBeNull();
    expect((await record()).error).toBeNull();
    const { data } = await db.from("app_errors").select("ref, count, status").eq("fingerprint", fp).single();
    expect(data!.count).toBe(2);
    expect(data!.ref).toMatch(/^E[0-9A-F]{5}$/);
  });

  it("an error marked fixed that happens again is opened again", async () => {
    await db.from("app_errors").update({ status: "fixed" }).eq("fingerprint", fp);
    await record();
    const { data } = await db.from("app_errors").select("status, count").eq("fingerprint", fp).single();
    expect(data).toEqual({ status: "open", count: 3 });
  });

  it("someone not signed in can't read errors or record them", async () => {
    const anon = createClient(url!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", { auth: { persistSession: false } });
    expect((await anon.from("app_errors").select("id")).data ?? []).toEqual([]);
    expect((await anon.rpc("record_app_error", { p_fingerprint: "x", p_source: "background", p_route: "x", p_method: null, p_message: "x", p_stack: null })).error).not.toBeNull();
  });
});
