"use server";

import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { keyTail, newSigningSecret, normalisePortalUrl, pingPortal, processPortalDeliveries, requeuePortalDeliveries } from "@/lib/portal-link";
import { portalEventsFrom } from "@/lib/portal-events";
import type { ActionState } from "@/components/forms/field";

async function guard() {
  const user = await requireSchoolArea("settings");
  await requireFeature(user.schoolId, "portal_link");
  return user;
}

/** Saves the school portal address, kiosk key and which events go. A blank key keeps the saved one. */
export async function savePortalLink(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await guard();
  const url = normalisePortalUrl(String(formData.get("url") ?? ""));
  if (!url) return { errors: { url: "Enter the portal's https address, e.g. https://yourschool.com/api/kiosk/tap" } };
  const key = String(formData.get("api_key") ?? "").trim();
  if (key && (key.length < 8 || key.length > 300 || /\s/.test(key))) return { errors: { api_key: "Paste the whole kiosk key, with no spaces." } };
  const matchBy = formData.get("match_by") === "admission" ? "admission" : "card";
  const enabled = formData.get("enabled") === "on";
  const events = portalEventsFrom(formData.getAll("events"));
  if (!events.length) return { errors: { events: "Tick at least one thing to send, or untick “Send to the portal” to pause." } };

  const db = createAdminClient();
  const { data: existing } = await db.from("portal_links").select("school_id").eq("school_id", user.schoolId).maybeSingle();
  if (!existing && !key) return { errors: { api_key: "Paste the kiosk key from the portal." } };
  const row = { url, match_by: matchBy, enabled, events, updated_at: new Date().toISOString(), ...(key ? { api_key: key, key_tail: keyTail(key), last_error: null } : {}) };
  const { error } = existing
    ? await db.from("portal_links").update(row).eq("school_id", user.schoolId)
    : await db.from("portal_links").insert({ school_id: user.schoolId, ...row, api_key: key, key_tail: keyTail(key) });
  if (error) {
    console.error("portal link save", error.code);
    return { errors: { _form: "Could not save. Please try again." } };
  }
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "portal.update", entity: "portal_links", entityId: user.schoolId, details: { url, matchBy, enabled, events, newKey: !!key } });
  revalidatePath("/settings");
  return { ok: enabled ? "Saved. TapIn now sends these to the school portal." : "Saved. Sending to the portal is paused." };
}

/** Checks the address and key with the portal, then sends anything that was waiting. */
export async function testPortalLink(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  const user = await guard();
  if (!checkRateLimit(`portal-test:${user.id}`, { max: 10, windowMs: 10 * 60_000 }).ok) return { errors: { _form: "Please wait a few minutes before testing again." } };
  const db = createAdminClient();
  const { data: link } = await db.from("portal_links").select("url, api_key").eq("school_id", user.schoolId).maybeSingle();
  if (!link) return { errors: { _form: "Save the portal address and key first." } };
  const r = await pingPortal(link.url as string, link.api_key as string);
  if (!r.ok) {
    await db.from("portal_links").update({ last_error: r.error }).eq("school_id", user.schoolId);
    revalidatePath("/settings");
    return { errors: { _form: r.error } };
  }
  await db.from("portal_links").update({ last_ok_at: new Date().toISOString(), last_error: null }).eq("school_id", user.schoolId);
  // Taps held back by a wrong key go now.
  await db.from("portal_deliveries").update({ next_at: new Date().toISOString() }).eq("school_id", user.schoolId).eq("status", "pending");
  await processPortalDeliveries(db, { limit: 50, schoolId: user.schoolId });
  revalidatePath("/settings");
  return { ok: `Connected${r.kiosk ? ` as "${r.kiosk}"` : ""}. The portal accepted TapIn's key.` };
}

/** Rejected and failed sends from the last week go again (e.g. once the portal has linked its cards). */
export async function resendPortalDeliveries(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  const user = await guard();
  if (!checkRateLimit(`portal-resend:${user.id}`, { max: 5, windowMs: 10 * 60_000 }).ok) return { errors: { _form: "Please wait a few minutes before sending again." } };
  const db = createAdminClient();
  const n = await requeuePortalDeliveries(db, user.schoolId!).catch(() => -1);
  if (n < 0) return { errors: { _form: "Could not send again. Please try again." } };
  if (n === 0) return { ok: "Nothing to send again." };
  const r = await processPortalDeliveries(db, { limit: 100, schoolId: user.schoolId });
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "portal.resend", entity: "portal_links", entityId: user.schoolId, details: { count: n } });
  revalidatePath("/settings");
  return { ok: `Sent ${n} again: ${r.sent} accepted, ${r.rejected} still not matched${r.retrying ? `, ${r.retrying} waiting` : ""}.` };
}

/** Shows the signing secret to an admin, to paste into the portal's settings. Logged. */
export async function revealPortalSecret(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  const user = await guard();
  if (!checkRateLimit(`portal-secret:${user.id}`, { max: 5, windowMs: 10 * 60_000 }).ok) return { errors: { _form: "Please wait a few minutes." } };
  const db = createAdminClient();
  const { data } = await db.from("portal_links").select("signing_secret").eq("school_id", user.schoolId).maybeSingle();
  if (!data?.signing_secret) return { errors: { _form: "Save the portal link first." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "portal.secret_view", entity: "portal_links", entityId: user.schoolId, details: {} });
  return { ok: "Copy it into the portal now. It won't stay on screen.", data: { secret: data.signing_secret as string } };
}

/** Makes a new signing secret. The portal must be given the new one, or it will refuse what TapIn sends. */
export async function rotatePortalSecret(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  const user = await guard();
  const db = createAdminClient();
  const secret = newSigningSecret();
  const { data, error } = await db.from("portal_links").update({ signing_secret: secret, updated_at: new Date().toISOString() }).eq("school_id", user.schoolId).select("school_id");
  if (error || !data?.length) return { errors: { _form: "Could not make a new secret. Save the portal link first." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "portal.secret_new", entity: "portal_links", entityId: user.schoolId, details: {} });
  revalidatePath("/settings");
  return { ok: "New secret made. Show it and paste it into the portal." };
}

/** Disconnects the portal: the key is deleted; nothing more is sent. */
export async function removePortalLink(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  const user = await guard();
  const db = createAdminClient();
  const { error } = await db.from("portal_links").delete().eq("school_id", user.schoolId);
  if (error) return { errors: { _form: "Could not disconnect. Please try again." } };
  await db.from("portal_deliveries").update({ status: "failed", error: "The portal was disconnected." }).eq("school_id", user.schoolId).eq("status", "pending");
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "portal.remove", entity: "portal_links", entityId: user.schoolId, details: {} });
  revalidatePath("/settings");
  return { ok: "School portal disconnected." };
}
