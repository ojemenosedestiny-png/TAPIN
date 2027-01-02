/**
 * Password reset for an account with two-factor login (authenticator app), against the real Supabase Auth: the reset
 * link alone can't change the password (Supabase wants aal2); with the authenticator code first, it can. This is the
 * order app/auth/new-password/actions.ts follows. One throwaway account, deleted after.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/password-reset-mfa.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHmac, randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const email = `reset-mfa-test-${Date.now()}@example.com`;
let db: SupabaseClient;
let userId = "";
let secret = "";

/** The authenticator app's 6-digit code (RFC 6238: SHA-1, 30 seconds). */
function totp(base32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of base32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const fresh = () => createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });

/** A browser that opened the reset link: signed in at aal1 only. */
async function fromResetLink(): Promise<SupabaseClient> {
  const { data, error } = await db.auth.admin.generateLink({ type: "recovery", email });
  if (error) throw new Error(error.message);
  const c = fresh();
  const { error: e } = await c.auth.verifyOtp({ token_hash: data.properties.hashed_token, type: "recovery" });
  if (e) throw new Error(e.message);
  return c;
}

describe.skipIf(!enabled)("password reset with two-factor login", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const pw = `T3st-${randomUUID()}`;
    const { data, error } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error) throw new Error(error.message);
    userId = data.user!.id;
    // Turn on two-factor login the way the Account page does.
    const c = fresh();
    await c.auth.signInWithPassword({ email, password: pw });
    const { data: f, error: fe } = await c.auth.mfa.enroll({ factorType: "totp" });
    if (fe) throw new Error(fe.message);
    secret = f.totp.secret;
    const { error: ve } = await c.auth.mfa.challengeAndVerify({ factorId: f.id, code: totp(secret) });
    if (ve) throw new Error(ve.message);
  }, 60_000);

  afterAll(async () => {
    if (userId) await db.auth.admin.deleteUser(userId);
  });

  it("the reset link alone can't change the password", async () => {
    const c = await fromResetLink();
    const { data: aal } = await c.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(aal).toMatchObject({ currentLevel: "aal1", nextLevel: "aal2" });
    const { error } = await c.auth.updateUser({ password: `N3w-${randomUUID()}` });
    expect(error?.code).toBe("insufficient_aal");
  }, 30_000);

  it("a wrong authenticator code is refused", async () => {
    const c = await fromResetLink();
    const { data: factors } = await c.auth.mfa.listFactors();
    const wrong = String((Number(totp(secret)) + 1) % 1_000_000).padStart(6, "0");
    const { error } = await c.auth.mfa.challengeAndVerify({ factorId: factors!.totp[0].id, code: wrong });
    expect(error).not.toBeNull();
  }, 30_000);

  it("with the authenticator code first, the new password saves and works", async () => {
    const c = await fromResetLink();
    const { data: factors } = await c.auth.mfa.listFactors();
    const { error: ve } = await c.auth.mfa.challengeAndVerify({ factorId: factors!.totp[0].id, code: totp(secret) });
    expect(ve).toBeNull();
    const pw = `N3w-${randomUUID()}`;
    const { error } = await c.auth.updateUser({ password: pw });
    expect(error).toBeNull();
    const { error: signIn } = await fresh().auth.signInWithPassword({ email, password: pw });
    expect(signIn).toBeNull();
  }, 30_000);
});
