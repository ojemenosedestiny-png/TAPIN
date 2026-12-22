/**
 * Set-password links for people TapIn adds (server only). The link is shown once and only its fingerprint is saved.
 * Opening it changes nothing (WhatsApp opens links to preview them); choosing a password uses it up.
 */
import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SITE_URL } from "@/lib/site";

type Db = SupabaseClient;
export const INVITE_DAYS = 7;
export const inviteHash = (token: string) => createHash("sha256").update(token).digest("hex");
/** Nobody ever sees this one: the person chooses their own with the link. */
export const unusedPassword = () => `aA1${randomBytes(32).toString("base64url")}`;

/** token: the end of the link, for a WhatsApp template's button. */
export type Invite = { link: string; token: string; name: string; school: string; phone: string | null; message: string };

/** Has this login ever been used? Then a link must not be able to change its password: they use "Forgot password". */
export async function hasSignedIn(db: Db, userId: string): Promise<boolean> {
  const { data, error } = await db.auth.admin.getUserById(userId);
  return !!error || !data.user || !!data.user.last_sign_in_at;
}

/** A fresh link; any earlier one for the same person stops working. Null if they have signed in before. */
export async function createInvite(db: Db, o: { userId: string; name: string; schoolId: string; school: string; phone: string | null; actorId: string; role?: string }): Promise<Invite | null> {
  if (await hasSignedIn(db, o.userId)) return null;
  const token = randomBytes(32).toString("base64url");
  const { error: old } = await db.from("login_invites").delete().eq("user_id", o.userId).is("used_at", null);
  const { error } = old ? { error: old } : await db.from("login_invites").insert({
    user_id: o.userId, school_id: o.schoolId, token_hash: inviteHash(token), phone: o.phone, created_by: o.actorId,
    expires_at: new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString(),
  });
  if (error) throw new Error(`invite ${error.code}`);
  const link = `${SITE_URL}/welcome/${token}`;
  const what = o.role ? `your TapIn ${o.role} account at ${o.school}` : `your TapIn login for ${o.school}`;
  return { link, token, name: o.name, school: o.school, phone: o.phone, message: `Hello ${o.name}, ${what} is ready. Choose your password here: ${link}\nThe link works once and lasts ${INVITE_DAYS} days. Please don't share it.` };
}

export type OpenInvite = { id: string; userId: string; schoolId: string; name: string; email: string; school: string };

/** Who a link is for, or null if it is wrong, used or too old. */
export async function openInvite(db: Db, token: string): Promise<OpenInvite | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { data } = await db.from("login_invites").select("id, user_id, school_id, users!login_invites_user_id_fkey(name, email), schools(name)")
    .eq("token_hash", inviteHash(token)).is("used_at", null).gt("expires_at", new Date().toISOString()).maybeSingle();
  // A parent's or a student's link has no staff login behind it (lib/family-invites.ts).
  const u = data?.user_id ? data.users as unknown as { name: string; email: string } | null : null;
  if (!data || !u) return null;
  return { id: data.id, userId: data.user_id, schoolId: data.school_id, name: u.name, email: u.email, school: (data.schools as unknown as { name: string }).name };
}

export type Accepted = { ok: true; invite: OpenInvite } | { ok: false; error: string };
const EXPIRED = "This link has been used or is too old. Ask whoever added you for a new one, or use Forgot password if you already chose a password.";

/** Uses the link up and sets the password. Two people pressing at once: only one gets through. */
export async function acceptInvite(db: Db, token: string, password: string): Promise<Accepted> {
  const invite = await openInvite(db, token);
  if (!invite) return { ok: false, error: EXPIRED };
  const { data: mine } = await db.from("login_invites").update({ used_at: new Date().toISOString() }).eq("id", invite.id).is("used_at", null).select("id");
  if (!mine?.length || (await hasSignedIn(db, invite.userId))) return { ok: false, error: EXPIRED };
  const { error } = await db.auth.admin.updateUserById(invite.userId, { password });
  if (error) {
    await db.from("login_invites").update({ used_at: null }).eq("id", invite.id); // let them try again
    return { ok: false, error: "Could not save that password. Try a different one." };
  }
  return { ok: true, invite };
}
