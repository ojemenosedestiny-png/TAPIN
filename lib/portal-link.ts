/**
 * School portal link (module connected_portal): sends what happens at the gate to the school's own portal, for schools
 * that already have their own website and parent portal.
 *  - Arrivals: POST <url> (…/api/kiosk/tap) with { cardId | studentId, tapId, tappedAt }, as the portal has always taken.
 *  - Departures, absences and pickups: POST …/api/kiosk/event with { event, eventId, at, cardId | studentId, details }.
 *    The database queues these itself (see the connected_portal migration); this file sends them.
 * Every request carries "Authorization: Bearer <key>", and is signed (Standard Webhooks) when the link has a secret.
 * The portal answers { ok, result, message, ... }. The spec for the portal's side: docs/portal-events-api.md.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { signStandardWebhook } from "@/lib/standard-webhooks";
import { schoolHas } from "@/lib/plans";
import type { PortalEvent } from "@/lib/portal-events";

export type MatchBy = "card" | "admission";
export type PortalPayload = { cardId?: string; studentId?: string; tapId: string; tappedAt: string };
export type PortalEventPayload = { event: Exclude<PortalEvent, "arrival">; eventId: string; at: string; cardId?: string; studentId?: string; details?: Record<string, unknown> };
export type PortalOutcome =
  | { kind: "sent"; result: string; message: string | null }
  | { kind: "rejected"; result: string; message: string | null } // the portal answered, but didn't mark the child (e.g. unknown card)
  | { kind: "retry"; error: string }                              // network trouble, rate limit or portal down: try again later
  | { kind: "failed"; error: string };                           // wrong key, kiosk turned off, bad address: retrying won't help


/** Attempts before giving up, and the wait before each retry. The portal refuses taps older than 7 days. */
export const PORTAL_RETRY_MINUTES = [1, 2, 5, 15, 30, 60, 180, 360] as const;
export const PORTAL_MAX_AGE_MS = 6.5 * 24 * 60 * 60 * 1000;

/** The tap address must be https. Accepts the full address or the site, e.g. "school.com" → https://school.com/api/kiosk/tap. */
export function normalisePortalUrl(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !u.hostname.includes(".") || u.username || u.password) return null;
  if (u.pathname === "/" || u.pathname === "") u.pathname = "/api/kiosk/tap";
  u.hash = "";
  return u.toString().replace(/\/+$/, "");
}

/** The connection-check address next to the tap address (…/tap → …/ping). */
export function pingUrl(tapUrl: string): string {
  return tapUrl.replace(/\/tap$/, "/ping");
}

/** The address for departures, absences and pickups, next to the tap address (…/tap → …/event). */
export function eventUrl(tapUrl: string): string {
  if (/\/tap$/.test(tapUrl)) return tapUrl.replace(/\/tap$/, "/event");
  return `${new URL(tapUrl).origin}/api/kiosk/event`;
}

export function keyTail(key: string): string {
  return key.trim().slice(-4);
}

/** A new signing secret, in the Standard Webhooks form the portal's libraries expect. */
export function newSigningSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

/** The three signature headers for one request (webhook-id is the tap or event id, so a retry keeps the same id). */
export function signatureHeaders(secret: string, id: string, body: string, now: Date = new Date()): Record<string, string> {
  const ts = String(Math.floor(now.getTime() / 1000));
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": signStandardWebhook(secret, id, ts, body) };
}

export function buildPortalPayload(opts: { matchBy: MatchBy; cardUid: string; admissionNo: string | null; tapEventId: number; tappedAt: Date }): PortalPayload | null {
  const base = { tapId: `tapin-${opts.tapEventId}`, tappedAt: opts.tappedAt.toISOString() };
  if (opts.matchBy === "admission") return opts.admissionNo?.trim() ? { studentId: opts.admissionNo.trim(), ...base } : null;
  return opts.cardUid ? { cardId: opts.cardUid, ...base } : null;
}

/** Reads the portal's answer and decides what to do next. */
export function interpretPortalResponse(status: number, body: unknown): PortalOutcome {
  const b = (body && typeof body === "object" ? body : {}) as { ok?: boolean; result?: string; message?: string; error?: string };
  const message = typeof b.message === "string" ? b.message.slice(0, 300) : null;
  const err = (fallback: string) => (typeof b.error === "string" ? b.error : typeof b.message === "string" ? b.message : fallback).slice(0, 300);
  if (status === 401) return { kind: "failed", error: `The portal refused the kiosk key (401): ${err("key missing or wrong")}` };
  if (status === 403) return { kind: "failed", error: `The portal has turned this kiosk off (403): ${err("forbidden")}` };
  if (status === 404) return { kind: "failed", error: "The portal address was not found (404). Check the address." };
  if (status === 429 || status >= 500) return { kind: "retry", error: `Portal ${status}: ${err("try again later")}` };
  if (status >= 200 && status < 300 && typeof b.result === "string") {
    return b.ok ? { kind: "sent", result: b.result.slice(0, 40), message } : { kind: "rejected", result: b.result.slice(0, 40), message };
  }
  if (status === 400 && typeof b.result === "string") return { kind: "rejected", result: b.result.slice(0, 40), message };
  return { kind: "failed", error: `Portal ${status}: ${err("unexpected answer")}` };
}

/** Sends one arrival or event. Signed when a secret is given. */
async function postPortal(url: string, key: string, id: string, payload: object, fetchImpl: typeof fetch, secret?: string | null): Promise<PortalOutcome> {
  const body = JSON.stringify(payload);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(secret ? signatureHeaders(secret, id, body) : {}) },
      body,
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
  } catch (e) {
    return { kind: "retry", error: `Could not reach the portal: ${(e as Error).message}`.slice(0, 300) };
  }
  return interpretPortalResponse(res.status, await res.json().catch(() => null));
}

export function postPortalTap(url: string, key: string, payload: PortalPayload, fetchImpl: typeof fetch = fetch, secret?: string | null): Promise<PortalOutcome> {
  return postPortal(url, key, payload.tapId, payload, fetchImpl, secret);
}

export function postPortalEvent(tapUrl: string, key: string, payload: PortalEventPayload, fetchImpl: typeof fetch = fetch, secret?: string | null): Promise<PortalOutcome> {
  return postPortal(eventUrl(tapUrl), key, payload.eventId, payload, fetchImpl, secret);
}

/** Checks the address and key with the portal's ping. */
export async function pingPortal(url: string, key: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: true; kiosk: string | null } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(pingUrl(url), { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000), redirect: "error", cache: "no-store" });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; kiosk?: string; error?: string } | null;
    if (res.ok && body?.ok) return { ok: true, kiosk: typeof body.kiosk === "string" ? body.kiosk : null };
    const o = interpretPortalResponse(res.status, body);
    return { ok: false, error: "error" in o ? o.error : `Portal ${res.status}` };
  } catch (e) {
    return { ok: false, error: `Could not reach the portal: ${(e as Error).message}`.slice(0, 300) };
  }
}

// ---------------------------------------------------------------------------- server side (service-role client)

type Db = SupabaseClient;
type Link = { school_id: string; url: string; api_key: string; match_by: MatchBy; enabled: boolean; signing_secret: string | null };

/** Queues one student sign-in for the portal. Does nothing when the school has no active link, or doesn't send arrivals. */
export async function queuePortalTap(db: Db, t: { schoolId: string; studentId: string; tapEventId: number; cardUid: string; admissionNo: string | null; tappedAt: Date }): Promise<boolean> {
  const { data: link, error } = await db.from("portal_links").select("match_by, enabled, events").eq("school_id", t.schoolId).maybeSingle();
  if (error || !link?.enabled) return false; // not set up: nothing to do
  if (!((link.events as string[] | null) ?? ["arrival"]).includes("arrival")) return false;
  if (!(await schoolHas(db, t.schoolId, "portal_link"))) return false;
  const payload = buildPortalPayload({ matchBy: link.match_by as MatchBy, cardUid: t.cardUid, admissionNo: t.admissionNo, tapEventId: t.tapEventId, tappedAt: t.tappedAt });
  if (!payload) return false;
  // next_at from this server's clock (not the database's), so the sender below, which uses the same clock, finds it due at once.
  const { error: insErr } = await db.from("portal_deliveries").insert({ school_id: t.schoolId, tap_event_id: t.tapEventId, student_id: t.studentId, event: "arrival", payload, next_at: new Date(Date.now() - 1000).toISOString() });
  if (insErr && insErr.code !== "23505") console.error("portal_deliveries insert", insErr.code);
  return !insErr;
}

/** Absences whose time has come, for every school that sends them (the database decides who). */
export async function queuePortalAbsences(db: Db): Promise<number> {
  const { data, error } = await db.rpc("queue_portal_absences");
  if (error) throw new Error(`queue_portal_absences: ${error.code ?? error.message}`);
  return (data as number) ?? 0;
}

export type PortalRunResult = { sent: number; rejected: number; failed: number; retrying: number };

// Events queued by the database are due at its own now(), which can run a little ahead of this server's clock.
// Anything due within this window counts as due, so the send straight after a tap doesn't skip it.
const CLOCK_GRACE_MS = 5_000;

/** Sends due deliveries. Called right after a tap (for that school) and every 2 minutes by the cron. */
export async function processPortalDeliveries(db: Db, opts: { limit?: number; schoolId?: string | null; now?: () => Date; fetchImpl?: typeof fetch } = {}): Promise<PortalRunResult> {
  const { limit = 50, schoolId = null, now = () => new Date(), fetchImpl = fetch } = opts;
  const out: PortalRunResult = { sent: 0, rejected: 0, failed: 0, retrying: 0 };
  let q = db.from("portal_deliveries").select("id, school_id, event, payload, attempts, created_at").eq("status", "pending").lte("next_at", new Date(now().getTime() + CLOCK_GRACE_MS).toISOString()).order("next_at").limit(limit);
  if (schoolId) q = q.eq("school_id", schoolId);
  const { data: due, error } = await q;
  if (error || !due?.length) return out;

  const schools = [...new Set(due.map((d) => d.school_id as string))];
  const { data: links } = await db.from("portal_links").select("school_id, url, api_key, match_by, enabled, signing_secret").in("school_id", schools);
  const linkOf = new Map(((links ?? []) as Link[]).map((l) => [l.school_id, l]));
  const moduleOn = new Map<string, boolean>();
  for (const s of schools) moduleOn.set(s, await schoolHas(db, s, "portal_link"));
  const blocked = new Set<string>(); // a school whose key was refused: stop sending its other taps this run

  for (const d of due) {
    const link = linkOf.get(d.school_id as string);
    const attempts = (d.attempts as number) + 1;
    const tooOld = now().getTime() - new Date(d.created_at as string).getTime() > PORTAL_MAX_AGE_MS;
    const off = !link || !link.enabled ? "The portal link is switched off." : !moduleOn.get(link.school_id) ? "The connected portal is switched off for this school." : null;
    if (off || tooOld) {
      await db.from("portal_deliveries").update({ status: "failed", error: off ?? "Too old for the portal (over 7 days).", attempts }).eq("id", d.id);
      out.failed++;
      continue;
    }
    if (!link || blocked.has(link.school_id)) continue;
    const o = (d.event as string) === "arrival" || !d.event
      ? await postPortalTap(link.url, link.api_key, d.payload as PortalPayload, fetchImpl, link.signing_secret)
      : await postPortalEvent(link.url, link.api_key, d.payload as PortalEventPayload, fetchImpl, link.signing_secret);
    const at = now().toISOString();
    if (o.kind === "sent" || o.kind === "rejected") {
      await db.from("portal_deliveries").update({ status: o.kind, result: o.result, message: o.message, attempts, sent_at: at, error: null }).eq("id", d.id);
      await db.from("portal_links").update({ last_ok_at: at, last_error: null }).eq("school_id", link.school_id);
      out[o.kind === "sent" ? "sent" : "rejected"]++;
      continue;
    }
    const wait = PORTAL_RETRY_MINUTES[attempts - 1];
    // A refused key won't fix itself, but the school may fix it in Settings: keep the tap waiting a while longer.
    if (o.kind === "failed") blocked.add(link.school_id);
    if (wait === undefined) {
      await db.from("portal_deliveries").update({ status: "failed", error: o.error, attempts }).eq("id", d.id);
      out.failed++;
    } else {
      await db.from("portal_deliveries").update({ attempts, error: o.error, next_at: new Date(now().getTime() + wait * 60_000).toISOString() }).eq("id", d.id);
      out.retrying++;
    }
    await db.from("portal_links").update({ last_error: o.error }).eq("school_id", link.school_id);
  }
  return out;
}

/**
 * Puts the school's rejected and failed deliveries from the last 6½ days back in the queue (e.g. after the portal
 * linked its cards, or the address was fixed). Returns how many.
 */
/** The oldest a send can be and still go again (the portal refuses anything older than 7 days). */
export function resendSince(now: Date = new Date()): string {
  return new Date(now.getTime() - PORTAL_MAX_AGE_MS).toISOString();
}

export async function requeuePortalDeliveries(db: Db, schoolId: string, now: Date = new Date()): Promise<number> {
  const since = resendSince(now);
  const { data, error } = await db.from("portal_deliveries")
    .update({ status: "pending", attempts: 0, next_at: new Date(now.getTime() - 1000).toISOString(), result: null, message: null, error: null, sent_at: null })
    .eq("school_id", schoolId).in("status", ["rejected", "failed"]).gte("created_at", since).select("id");
  if (error) throw new Error(`requeue: ${error.code ?? error.message}`);
  return data?.length ?? 0;
}
