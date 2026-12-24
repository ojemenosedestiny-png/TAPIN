/**
 * Modules against the real database: packages, single switches with dates, and the data walls behind them.
 * Runs on throwaway schools and deletes them. Sends nothing.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/modules.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `modules-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const ids: Record<string, string> = {};
const logins: string[] = [];
const as: Record<string, SupabaseClient> = {};
let db: SupabaseClient;

const ins = async (table: string, row: Record<string, unknown>) => {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
};
const access = async (school: string) => (await db.rpc("school_access", { p_school: school })).data as { features: Record<string, boolean>; modules: Record<string, boolean> };
const on = async (school: string) => Object.entries((await access(school)).modules).filter(([, v]) => v).map(([k]) => k).sort();
const flip = (school: string, module: string, enabledNow: boolean, starts_on: string | null = null, ends_on: string | null = null) =>
  db.from("school_modules").upsert({ school_id: school, module, enabled: enabledNow, starts_on, ends_on }, { onConflict: "school_id,module" });
const clear = (school: string) => db.from("school_modules").delete().eq("school_id", school);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
const seen = async (who: string, table: string) => {
  const { data, error } = await as[who]!.from(table).select("school_id");
  if (error) throw new Error(error.message);
  return data.map((r) => r.school_id as string);
};

describe.skipIf(!enabled)("modules", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    for (const plan of ["basic", "standard", "premium"]) ids[plan] = await ins("schools", { name: `${tag}-${plan}`, plan });
    ids.office = await ins("schools", { name: `${tag}-office`, plan: "premium", kind: "organisation" });
    for (const [who, school] of [["a", ids.premium], ["b", ids.standard]] as const) {
      const email = `${tag}-${who}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      await db.from("users").insert({ id: data.user!.id, email, name: who, role: "school_admin", school_id: school });
      as[who] = createClient(url!, anonKey!, { auth: { persistSession: false } });
      const { error } = await as[who]!.auth.signInWithPassword({ email, password: pw });
      if (error) throw new Error(error.message);
      await ins("vendors", { school_id: school, name: "Tuck shop" });
      await ins("subjects", { school_id: school, name: "Maths" });
    }
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of Object.values(ids)) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("each package has its modules, and a module that isn't built is never on", async () => {
    const safety = ["gate_tap", "safe_pickup", "whatsapp_assistant"];
    const smart = [...safety, "class_tap", "fees_accounts", "parent_portal", "wallet"];
    // Each package gets exactly the built modules of its own package and the ones below it. Read from the
    // catalogue, so a module that gets built later doesn't make this test stale.
    const { data: catalogue, error } = await db.from("modules").select("key, package, built");
    if (error) throw new Error(`modules: ${error.message}`);
    const rank = { basic: 0, standard: 1, premium: 2 } as Record<string, number>;
    const builtUpTo = (pkg: string) => (catalogue ?? []).filter((m) => m.built && rank[m.package as string]! <= rank[pkg]!).map((m) => m.key as string).sort();
    expect(await on(ids.basic!)).toEqual(builtUpTo("basic"));
    expect(builtUpTo("basic")).toEqual(expect.arrayContaining(safety));
    expect(await on(ids.standard!)).toEqual(builtUpTo("standard"));
    expect(builtUpTo("standard")).toEqual(expect.arrayContaining(smart));
    expect(await on(ids.premium!)).toEqual(builtUpTo("premium"));
    expect(builtUpTo("premium")).toEqual(expect.arrayContaining([...smart, "director_report", "media_gallery"]));
    // A module that isn't built can't be switched on (when every module is built there is nothing to try).
    const unbuilt = (catalogue ?? []).find((m) => !m.built);
    if (unbuilt) expect((await flip(ids.premium!, unbuilt.key as string, true)).error?.message).toContain("module_not_built");
  });

  it("offices have no modules, and no wallet or fees", async () => {
    const a = await access(ids.office!);
    expect(a.modules).toEqual({});
    expect(a.features).toMatchObject({ attendance: true, wallet: false, fees: false, parent_portal: false });
    expect((await flip(ids.office!, "wallet", true)).error?.message).toContain("modules_are_for_schools");
  });

  it("an add-on works only between its dates", async () => {
    await flip(ids.basic!, "class_tap", true, day(-3), day(0));
    expect((await access(ids.basic!)).features).toMatchObject({ class_mode: true, missing_child: true, wallet: false });
    await flip(ids.basic!, "class_tap", true, day(-3), day(-1));
    expect((await access(ids.basic!)).features.class_mode).toBe(false);
    await clear(ids.basic!);
  });

  it("switched off: the database refuses reads and writes for that school only, and gives everything back later", async () => {
    expect(await seen("a", "vendors")).toEqual([ids.premium]);
    await flip(ids.premium!, "wallet", false);
    await flip(ids.premium!, "class_tap", false);
    expect(await seen("a", "vendors")).toEqual([]);
    expect(await seen("a", "subjects")).toEqual([]);
    expect((await as.a!.from("subjects").insert({ school_id: ids.premium, name: "Biology" })).error?.message).toContain("row-level security");
    expect(await seen("b", "vendors")).toEqual([ids.standard]);
    await clear(ids.premium!);
    expect(await seen("a", "vendors")).toEqual([ids.premium]);
    expect((await as.a!.from("subjects").insert({ school_id: ids.premium, name: "Biology" })).error).toBeNull();
  });

  it("a school admin can't see the module list, or switch anything", async () => {
    expect((await as.a!.from("modules").select("key")).data ?? []).toEqual([]);
    expect((await as.a!.from("school_modules").insert({ school_id: ids.premium, module: "wallet", enabled: true })).error).not.toBeNull();
    expect((await as.a!.rpc("school_access", { p_school: ids.standard })).error).not.toBeNull();
  });
});
