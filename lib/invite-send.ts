/**
 * Sending someone their personal set-up link (server only). With the WhatsApp template
 * (WHATSAPP_TEMPLATE_ACCOUNT_INVITE=school_account_invite:3) and their number, TapIn sends it; otherwise the link is
 * shown once to whoever pressed the button, to send from their own WhatsApp. The link itself is never logged.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAudit } from "@/lib/audit";
import { createInvite, type Invite } from "@/lib/invites";
import { metaReady, metaTemplateFor, sendMetaTemplate } from "@/lib/meta-whatsapp";

type Db = SupabaseClient;

export type Delivery =
  | { status: "sent"; invite: Invite }
  | { status: "share"; invite: Invite }
  | { status: "signed_in" }
  | { status: "error" };

/** Can links go out by WhatsApp from TapIn's number? */
export function inviteTemplateReady(): boolean {
  return metaReady() && !!metaTemplateFor("account_invite");
}

/** Makes a fresh link (the one before stops working) and sends it by WhatsApp when it can. */
export async function deliverInvite(
  db: Db,
  o: { userId: string; name: string; schoolId: string; school: string; role: string; phone: string | null; actorId: string },
  send: typeof sendMetaTemplate = sendMetaTemplate,
): Promise<Delivery> {
  const invite = await createInvite(db, o).catch((e) => { console.error("invite", (e as Error).message); return undefined; });
  if (invite === null) return { status: "signed_in" };
  if (!invite) return { status: "error" };
  const template = metaReady() ? metaTemplateFor("account_invite") : null;
  let sent = false;
  if (template && invite.phone) {
    // "Welcome {{1}}, set up your TapIn {{2}} account at {{3}}…" with a "Set up account" button ending in the code.
    const r = await send(invite.phone, template, { 1: o.name, 2: o.role, 3: o.school, button: invite.token });
    sent = r.ok;
    if (!r.ok) console.error("invite whatsapp", r.error.slice(0, 160));
  }
  await writeAudit({ schoolId: o.schoolId, actorId: o.actorId, action: "user.invite", entity: "users", entityId: o.userId, details: { name: o.name, role: o.role, sent: sent ? "by WhatsApp" : "link shown to send" } });
  return { status: sent ? "sent" : "share", invite };
}

export type LinkState = { lastSignIn: string | null; state: "active" | "invited" | "expired" | "none"; expires: string | null; phone: string | null };

/** For a team list: has each person signed in (and when), or is their link waiting, or out of date? */
export async function linkStates(db: Db, schoolId: string, userIds: string[]): Promise<Map<string, LinkState>> {
  const ids = [...new Set(userIds)];
  const [seen, { data: invites }] = await Promise.all([
    Promise.all(ids.map(async (id) => {
      const { data, error } = await db.auth.admin.getUserById(id);
      return [id, error ? undefined : data.user?.last_sign_in_at ?? null] as const;
    })),
    ids.length ? db.from("login_invites").select("user_id, expires_at, used_at, phone, created_at").eq("school_id", schoolId).in("user_id", ids).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
  ]);
  const latest = new Map<string, { expires_at: string; used_at: string | null; phone: string | null }>();
  for (const i of (invites ?? []) as { user_id: string; expires_at: string; used_at: string | null; phone: string | null }[]) if (!latest.has(i.user_id)) latest.set(i.user_id, i);
  const now = Date.now();
  return new Map(seen.map(([id, last]) => {
    const inv = latest.get(id);
    // Couldn't ask: say nothing rather than guess (undefined), and offer no link.
    const state: LinkState["state"] = last !== null ? "active" : !inv || inv.used_at ? "none" : Date.parse(inv.expires_at) > now ? "invited" : "expired";
    return [id, { lastSignIn: last ?? null, state, expires: inv && !inv.used_at ? inv.expires_at : null, phone: inv?.phone ?? null }];
  }));
}
