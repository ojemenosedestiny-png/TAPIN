/**
 * Sign-in security against the real database (migration 20270116000001): 5 wrong passwords lock an account for 15
 * minutes; locks, codes and the two-step switch are out of reach of signed-in staff. One throwaway school, deleted after.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/sign-in-security.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { lockKey, lockedFor, rightPassword, wrongPassword } from "@/lib/auth/lockout";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `security-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
let db: SupabaseClient, staff: SupabaseClient;
let school = "", login = "";

describe.skipIf(!enabled)("sign-in security", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { error: ready } = await db.from("users").select("whatsapp_two_step").limit(1);
    if (ready) throw new Error("Run the database update (20270116000001_sign_in_security) first.");
    const { data: s, error } = await db.from("schools").insert({ name: `${tag} A`, plan: "premium" }).select("id").single();
    if (error) throw new Error(error.message);
    school = s.id;
    const email = `${tag}@example.com`;
    const { data: u } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
    login = u.user!.id;
    await db.from("users").insert({ id: login, email, name: "Test Director", role: "director", school_id: school });
    staff = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { error: e } = await staff.auth.signInWithPassword({ email, password: pw });
    if (e) throw new Error(e.message);
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    await db.from("sign_in_locks").delete().eq("key", lockKey("staff", `${tag}@example.com`));
    if (school) await db.from("schools").delete().eq("id", school);
    if (login && (await db.auth.admin.deleteUser(login)).error) await db.auth.admin.deleteUser(login);
  });

  it("locks an account on the 5th wrong password, and a right one doesn't undo it", async () => {
    const key = lockKey("staff", `${tag}@example.com`);
    for (let i = 0; i < 4; i++) expect(await wrongPassword(key)).toBeNull();
    expect(await wrongPassword(key)).toBe(15);
    expect(await lockedFor(key)).toBe(15);
    await rightPassword(key);
    expect(await lockedFor(key)).toBe(15);
  });

  it("keeps locks, codes and the two-step switch out of reach of signed-in staff", async () => {
    expect((await staff.from("sign_in_locks").select("*")).data ?? []).toEqual([]);
    expect((await staff.from("sign_in_codes").select("*")).data ?? []).toEqual([]);
    expect((await staff.rpc("sign_in_succeeded", { p_key: "k".repeat(64) })).error).not.toBeNull();
    expect((await staff.rpc("sign_in_locked", { p_key: "k".repeat(64) })).error).not.toBeNull();
    await db.from("users").update({ whatsapp_two_step: true }).eq("id", login);
    await staff.from("users").update({ whatsapp_two_step: false }).eq("id", login);
    const { data } = await db.from("users").select("whatsapp_two_step").eq("id", login).single();
    expect(data!.whatsapp_two_step).toBe(true);
  });
});
