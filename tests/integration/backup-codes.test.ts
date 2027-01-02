/**
 * Backup sign-in codes against the real database (migration 20270207000001). One throwaway school and Director,
 * deleted after.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/backup-codes.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes, randomUUID } from "node:crypto";
import { backupCodeStatus, makeBackupCodes, redeemBackupCode } from "@/lib/auth/backup-codes";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `backup-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
let db: SupabaseClient, staff: SupabaseClient;
let school = "", login = "";

/** A waiting sign-in, as after the password (the WhatsApp code itself doesn't matter here). */
const waiting = async (attempts = 0) => {
  await db.from("sign_in_codes").delete().eq("user_id", login);
  const { error } = await db.from("sign_in_codes").insert({
    user_id: login, purpose: "sign_in", code_hash: randomBytes(32).toString("hex"), pending_hash: randomBytes(32).toString("hex"),
    attempts, expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  if (error) throw new Error(error.message);
};

describe.skipIf(!enabled)("backup sign-in codes", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { error: ready } = await db.from("sign_in_backup_codes").select("id").limit(1);
    if (ready) throw new Error("Run the database update (20270207000001_sign_in_backup_codes) first.");
    const { data: s, error } = await db.from("schools").insert({ name: `${tag} A`, plan: "premium" }).select("id").single();
    if (error) throw new Error(error.message);
    school = s.id;
    const email = `${tag}@example.com`;
    const { data: u } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
    login = u.user!.id;
    await db.from("users").insert({ id: login, email, name: "Test Director", role: "director", school_id: school, whatsapp_two_step: true });
    staff = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { error: e } = await staff.auth.signInWithPassword({ email, password: pw });
    if (e) throw new Error(e.message);
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    if (login) await db.from("sign_in_codes").delete().eq("user_id", login);
    if (school) await db.from("schools").delete().eq("id", school);
    if (login && (await db.auth.admin.deleteUser(login)).error) await db.auth.admin.deleteUser(login);
  });

  let codes: string[] = [];

  it("makes 10 codes, stored only as hashes", async () => {
    codes = (await makeBackupCodes(db, login))!;
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    const { data } = await db.from("sign_in_backup_codes").select("code_hash").eq("user_id", login);
    expect(data).toHaveLength(10);
    for (const r of data!) for (const c of codes) expect(r.code_hash).not.toContain(c.replace("-", ""));
    expect(await backupCodeStatus(db, login)).toMatchObject({ left: 10, total: 10, lastUsed: null });
  });

  it("a right code signs in once (typed in lower case, no dash) and closes the WhatsApp code", async () => {
    await waiting();
    expect(await redeemBackupCode(db, login, codes[0].replace("-", " ").toLowerCase())).toBe("ok");
    expect((await db.from("sign_in_codes").select("user_id").eq("user_id", login)).data).toEqual([]);
    expect((await backupCodeStatus(db, login))!.left).toBe(9);
    await waiting();
    expect(await redeemBackupCode(db, login, codes[0])).toBe("wrong");
  });

  it("wrong codes use up the same 5 tries", async () => {
    await waiting(3);
    expect(await redeemBackupCode(db, login, "AAAA-AAAA")).toBe("wrong");
    expect(await redeemBackupCode(db, login, "AAAA-AAAA")).toBe("expired");
    expect(await redeemBackupCode(db, login, codes[1])).toBe("expired");
  });

  it("without a waiting sign-in, a right code does nothing", async () => {
    await db.from("sign_in_codes").delete().eq("user_id", login);
    expect(await redeemBackupCode(db, login, codes[1])).toBe("expired");
    expect((await backupCodeStatus(db, login))!.left).toBe(9);
  });

  it("a new set cancels the old one", async () => {
    const fresh = (await makeBackupCodes(db, login))!;
    await waiting();
    expect(await redeemBackupCode(db, login, codes[2])).toBe("wrong");
    expect(await redeemBackupCode(db, login, fresh[0])).toBe("ok");
  });

  it("the person can count their own codes but not change them; others see none", async () => {
    const { data: own } = await staff.from("sign_in_backup_codes").select("used_at");
    expect(own).toHaveLength(10);
    await staff.from("sign_in_backup_codes").update({ used_at: null }).eq("user_id", login);
    await staff.from("sign_in_backup_codes").delete().eq("user_id", login);
    await staff.from("sign_in_backup_codes").insert({ user_id: login, salt: "x", code_hash: "y" });
    expect((await backupCodeStatus(db, login))).toMatchObject({ left: 9, total: 10 });
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("sign_in_backup_codes").select("*")).data ?? []).toEqual([]);
  });
});
