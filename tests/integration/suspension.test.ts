/**
 * Suspending a school against the real database: safety keeps working, paid extras stop, reactivating gives everything
 * back, and set-password links stay out of everyone's reach. Runs on a throwaway school and deletes it. Sends nothing.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/suspension.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `suspension-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
let db: SupabaseClient, admin: SupabaseClient, school = "", login = "";
const access = async () => (await db.rpc("school_access", { p_school: school })).data as { features: Record<string, boolean>; modules: Record<string, boolean> };
const setStatus = (status: string) => db.from("schools").update({ status }).eq("id", school);

describe.skipIf(!enabled)("suspending a school", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { data, error } = await db.from("schools").insert({ name: tag, plan: "premium" }).select("id").single();
    if (error) throw new Error(error.message);
    school = data.id;
    const email = `${tag}@example.com`;
    const { data: u } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
    login = u.user!.id;
    await db.from("users").insert({ id: login, email, name: "Admin", role: "school_admin", school_id: school });
    await db.from("vendors").insert({ school_id: school, name: "Tuck shop" });
    admin = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { error: e } = await admin.auth.signInWithPassword({ email, password: pw });
    if (e) throw new Error(e.message);
  });

  afterAll(async () => {
    if (!db) return;
    if (school) await db.from("schools").delete().eq("id", school);
    if (login) await db.auth.admin.deleteUser(login);
  });

  it("keeps safety on, turns the rest off, and gives it all back", async () => {
    const before = await access();
    expect(before.features.wallet).toBe(true);
    expect((await setStatus("suspended")).error).toBeNull();
    const during = await access();
    expect(during.features).toMatchObject({ attendance: true, pickup: true, emergency: true, child_safety: true, wallet: false, fees: false, moments: false, parent_portal: false, lessons: false });
    expect(Object.entries(during.modules).filter(([, v]) => v).map(([k]) => k).sort()).toEqual(["gate_tap", "safe_pickup", "whatsapp_assistant"]);
    expect((await admin.from("vendors").select("id")).data ?? []).toEqual([]);
    expect((await setStatus("active")).error).toBeNull();
    expect(await access()).toEqual(before);
    expect((await admin.from("vendors").select("id")).data).toHaveLength(1);
  });

  it("the school can't lift it itself, or read anyone's links", async () => {
    await setStatus("suspended");
    await admin.from("schools").update({ status: "active" }).eq("id", school);
    expect((await db.from("schools").select("status").eq("id", school).single()).data?.status).toBe("suspended");
    expect((await admin.from("login_invites").select("id")).error).not.toBeNull();
    await setStatus("active");
  });
});
