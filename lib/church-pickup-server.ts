import { createHash, randomInt, randomUUID } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { KioskDevice } from "@/lib/kiosk-auth";
import type { PickupAnswer, PickupChild, PickupMethod, RefusedReason, ReleaseAnswer, ReleaseRequest, WorkerAnswer } from "@/lib/church-pickup";
import { PASS_ENDED, phoneTail } from "@/lib/church-pickup";
import { listNames } from "@/lib/church-desk";
import { misreadCard } from "@/lib/cards-server";
import { afterWrongCode, codeLocked } from "@/lib/handover";
import { hashPickupCode, hashQrToken, normalisePickupCode, parsePickupQr } from "@/lib/pickup";
import { signed } from "@/lib/pickup-server";
import { normaliseNgPhone } from "@/lib/phone";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { tryStaffPin } from "@/lib/staff-security-server";
import { staffPinLocked } from "@/lib/staff-security";
import { messagingApi, sendSms, sendWhatsAppTemplate, termiiConfig, whatsappTemplateFor } from "@/lib/termii";
import { markCollected } from "@/lib/emergency-server";
import { friendlyTime, localDate } from "@/lib/time";

type Db = ReturnType<typeof createAdminClient>;

const VERIFIED_MS = 5 * 60_000;
const OTP_MS = 10 * 60_000;
const CODE_LOCKED = "Code entry is locked after too many wrong codes. It opens again in 15 minutes.";

/* ------------------------------------------------------------------ the worker */

/**
 * A children's church worker signs in on this tablet: staff card, then their own PIN. The PIN is always asked, whatever
 * the church chose for staff check-in. Anyone else signed in here is signed out.
 */
export async function signInWorker(db: Db, device: KioskDevice, uid: string, pin: string | undefined, now = new Date()): Promise<WorkerAnswer> {
  const here = device.school.id;
  const no = (error: string): WorkerAnswer => ({ result: "no", error });
  const { data: exact } = await db.from("cards").select("id, holder_type, holder_id, status").eq("uid", uid).eq("school_id", here).maybeSingle();
  const card = exact ?? (await misreadCard(db, here, uid));
  if (!card || card.holder_type !== "staff") return no("That isn't a worker's card. Tap your own staff card.");
  if (card.status !== "active") return no("This card has been blocked. Please see the church office.");
  const [{ data: staff }, { data: allowed }, { data: row }] = await Promise.all([
    db.from("staff").select("id, name, status").eq("id", card.holder_id).eq("school_id", here).maybeSingle(),
    db.from("church_workers").select("staff_id").eq("staff_id", card.holder_id).eq("school_id", here).maybeSingle(),
    db.from("staff_pins").select("pin_hash, failures, locked_until").eq("staff_id", card.holder_id).maybeSingle(),
  ]);
  if (!staff || staff.status !== "active" || !allowed) return no("You aren't down as a children's church worker. The church office can add you on the Staff page.");
  if (!row) return no("You have no PIN yet. The church office can set one on the Staff page.");
  if (staffPinLocked(row.locked_until, now)) return no(`Too many wrong PINs. Try again after ${friendlyTime(row.locked_until!, device.school.timezone)}.`);
  const name = staff.name as string;
  const first = name.split(/\s+/)[0]!;
  if (!pin) return { result: "pin", first, photo_url: null };
  const tried = await tryStaffPin(db, device, row, { staffId: staff.id, name, pin, alert: true }, now);
  if (!tried.ok) return tried.locked ? no(tried.error) : { result: "pin", first, photo_url: null, error: tried.error };

  await db.from("church_worker_sessions").update({ ended_at: now.toISOString() }).eq("device_id", device.id).is("ended_at", null);
  const { data: session, error } = await db.from("church_worker_sessions").insert({ school_id: here, device_id: device.id, staff_id: staff.id }).select("id").single();
  if (error) throw new Error(`worker sign-in (${error.code})`);
  await audit(db, device, "worker.sign_in", { actor_id: staff.id });
  return { result: "ok", worker: { id: session.id as string, first } };
}

export async function signOutWorker(db: Db, device: KioskDevice, worker: string) {
  await db.from("church_worker_sessions").update({ ended_at: new Date().toISOString() }).eq("id", worker).eq("device_id", device.id).is("ended_at", null);
}

async function audit(db: Db, device: KioskDevice, action: string, o: { actor_id: string | null; person_id?: string | null; child_id?: string | null; details?: Record<string, unknown> }) {
  const { error } = await db.from("church_audit").insert({ school_id: device.school.id, device_id: device.id, action, details: {}, ...o });
  if (error) console.error("church audit", error.code);
}

/* ------------------------------------------------------------------ who is collecting */

export type Ask =
  | { by: "card"; uid: string }
  | { by: "phone"; phone: string }
  | { by: "otp"; pickup: string; otp: string }
  | { by: "code"; code: string }
  | { by: "qr"; text: string }
  | { by: "mismatch"; pickup: string | null; uid: string | null };

/** Sends the one-time code. Swapped in tests. */
export type OtpSender = (phone: string, otp: string) => Promise<boolean>;
export const sendPickupOtp: OtpSender = async (phone, otp) => {
  const api = messagingApi();
  const template = whatsappTemplateFor("otp");
  if (api && template && (await sendWhatsAppTemplate(api, phone, template, { "1": otp })).ok) return true;
  const sms = termiiConfig();
  return !!sms && (await sendSms(sms, phone, `Your Tapin pickup code is ${otp}. Show it to the children's church worker. It works for 10 minutes.`)).ok;
};

const hashOtp = (pickup: string, otp: string) => createHash("sha256").update(`pickup:${pickup}:${otp}`).digest("hex");
const PERSON = "id, name, relationship, photo_url, status, card_blocked, guardian_id";
type Person = { id: string; name: string; relationship: string | null; photo_url: string | null; status: string; card_blocked: boolean; guardian_id: string | null };

/** One step of proving who is collecting. Everything is checked against the signed-in worker on this tablet first. */
export async function askPickup(db: Db, device: KioskDevice, worker: string, ask: Ask, send: OtpSender = sendPickupOtp, now = new Date()): Promise<PickupAnswer> {
  const here = device.school.id;
  const { data: staffId, error } = await db.rpc("church_worker", { p_school: here, p_device: device.id, p_session: worker });
  if (error) throw new Error(`church worker (${error.code})`);
  if (!staffId) return { result: "signed_out" };
  const ctx: Ctx = { db, device, worker, staffId: staffId as string, now };

  if (ask.by === "card") {
    const { data: exact } = await db.from("pickup_people").select(PERSON).eq("school_id", here).eq("card_uid", ask.uid).maybeSingle();
    if (!exact) return refuse(ctx, "unknown", { uid: ask.uid });
    return offerPerson(ctx, "card", exact as Person);
  }

  if (ask.by === "qr") {
    if (!(await checkRateLimitShared(`church-qr:${device.id}`, { max: 60, windowMs: 10 * 60_000 })).ok) return { result: "invalid", error: "Too many scans. Wait a few minutes." };
    const qr = parsePickupQr(ask.text);
    if (!qr) return { result: "invalid", error: "That isn't a Tapin pickup pass." };
    if (qr.kind === "code") return oneDayCode(ctx, qr.code);
    const { data } = await db.from("pickup_people").select(`${PERSON}, qr_until`).eq("school_id", here).eq("qr_token_hash", hashQrToken(qr.token)).maybeSingle();
    if (data?.status === "active" && data.qr_until && Date.parse(data.qr_until as string) <= now.getTime()) return { result: "invalid", error: PASS_ENDED };
    return data ? offerPerson(ctx, "qr", data as unknown as Person) : refuse(ctx, "unknown", { uid: "QR" });
  }

  if (ask.by === "code") {
    const code = normalisePickupCode(ask.code);
    return code ? oneDayCode(ctx, code) : { result: "invalid", error: "Enter the 6-digit code." };
  }

  if (ask.by === "phone") return phoneCode(ctx, ask.phone, send);

  if (ask.by === "otp") {
    if (!/^\d{6}$/.test(ask.otp)) return { result: "invalid", error: "Enter the 6-digit code." };
    const { data: state, error: e } = await db.rpc("church_pickup_verify", { p_school: here, p_device: device.id, p_pickup: ask.pickup, p_hash: hashOtp(ask.pickup, ask.otp) });
    if (e) throw new Error(`pickup code (${e.code})`);
    if (state === "wrong") return { result: "invalid", error: "That code isn't right. Check the WhatsApp message." };
    if (state !== "ok") return { result: "invalid", error: "That code no longer works. Go back and send a new one." };
    const { data: p } = await db.from("church_pickups").select(`id, children, pickup_people(${PERSON})`).eq("id", ask.pickup).single();
    const person = p!.pickup_people as unknown as Person;
    if (person.status !== "active") return refuse(ctx, "stopped", { person });
    return offer(ctx, p!.id as string, "otp", p!.children as string[], person);
  }

  // The worker pressed "Wristband doesn't match".
  const { data: p } = ask.pickup ? await db.from("church_pickups").select(`pickup_people(${PERSON})`).eq("id", ask.pickup).eq("device_id", device.id).maybeSingle() : { data: null };
  if (ask.pickup) await db.from("church_pickups").update({ expires_at: now.toISOString() }).eq("id", ask.pickup).eq("device_id", device.id);
  return refuse(ctx, "mismatch", { person: (p?.pickup_people as unknown as Person | null) ?? null, uid: ask.uid });
}

type Ctx = { db: Db; device: KioskDevice; worker: string; staffId: string; now: Date };

async function offerPerson(ctx: Ctx, method: "card" | "qr", person: Person): Promise<PickupAnswer> {
  if (person.status !== "active") return refuse(ctx, "stopped", { person });
  if (method === "card" && person.card_blocked) return refuse(ctx, "blocked", { person });
  const { data: links } = await ctx.db.from("pickup_people_students").select("student_id").eq("person_id", person.id);
  return open(ctx, method, (links ?? []).map((l) => l.student_id as string), person, null);
}

/** Saves who was proven and what they may take, then shows the children. */
async function open(ctx: Ctx, method: PickupMethod, children: string[], person: Person | null, code: { id: string; name: string } | null): Promise<PickupAnswer> {
  if (!children.length) return refuse(ctx, "not_linked", { person });
  const { data, error } = await ctx.db.from("church_pickups").insert({
    school_id: ctx.device.school.id, device_id: ctx.device.id, worker_session: ctx.worker, method, person_id: person?.id ?? null, code_id: code?.id ?? null,
    children, verified_at: ctx.now.toISOString(), expires_at: new Date(ctx.now.getTime() + VERIFIED_MS).toISOString(),
  }).select("id").single();
  if (error) throw new Error(`pickup (${error.code})`);
  return offer(ctx, data.id as string, method, children, person, code?.name);
}

async function offer(ctx: Ctx, id: string, method: PickupMethod, children: string[], person: Person | null, codeName?: string): Promise<PickupAnswer> {
  const { db, device, now } = ctx;
  const tz = device.school.timezone;
  const since = localDate(new Date(now.getTime() - 86_400_000), tz);
  const { data, error } = await db.from("church_checkins")
    .select("child_id, code, checked_in_at, released_at, rooms(name), students(first_name, photo_url, consent_at), service_sessions!inner(date), pickup_people!church_checkins_released_to_fkey(name)")
    .eq("school_id", device.school.id).in("child_id", children).gte("service_sessions.date", since).order("checked_in_at", { ascending: false });
  if (error) throw new Error(`pickup children (${error.code})`);
  const rows = (data ?? []) as unknown as {
    child_id: string; code: string; checked_in_at: string; released_at: string | null; rooms: { name: string } | null;
    students: { first_name: string; photo_url: string | null; consent_at: string | null }; pickup_people: { name: string } | null;
  }[];
  const inside = new Map<string, PickupChild>();
  for (const r of rows.filter((x) => !x.released_at)) {
    if (!inside.has(r.child_id)) inside.set(r.child_id, { id: r.child_id, first: r.students.first_name, code: r.code, room: r.rooms?.name ?? null, photo: r.students.consent_at ? r.students.photo_url : null });
  }
  const name = person?.name ?? codeName ?? "One-day code";
  if (inside.size) {
    const photos = await signed(db, [person?.photo_url ?? null]);
    return {
      result: "offer",
      offer: { id, method, name, relationship: person?.relationship ?? null, photo_url: person?.photo_url ? photos.get(person.photo_url) ?? null : null, children: [...inside.values()].sort((a, b) => a.first.localeCompare(b.first)) },
    };
  }
  // Nobody left to take: the other parent was first, or this person has nothing to do with today's children.
  const last = rows[0];
  if (last?.released_at) return { result: "collected", name: last.students.first_name, by: last.pickup_people?.name ?? null, time: friendlyTime(last.released_at, tz) };
  return refuse(ctx, "not_linked", { person });
}

/** A code a parent got by replying 6 on WhatsApp. Five wrong ones lock code entry on this tablet for 15 minutes. */
async function oneDayCode(ctx: Ctx, code: string): Promise<PickupAnswer> {
  const { db, device, now } = ctx;
  const here = device.school.id;
  const { data: dev } = await db.from("devices").select("code_failures, code_locked_until").eq("id", device.id).single();
  if (codeLocked(dev?.code_locked_until as string | null, now)) return { result: "invalid", error: CODE_LOCKED };
  // Last night's too: a vigil ends after midnight.
  const dates = [now, new Date(now.getTime() - 86_400_000)].map((d) => localDate(d, device.school.timezone));
  const { data: hits } = await db.from("pickup_codes").select("id, person_name, source, valid_date, pickup_code_students(student_id)")
    .eq("school_id", here).in("valid_date", dates).eq("code_hash", hashPickupCode(here, code)).is("used_at", null).order("valid_date", { ascending: false }).limit(1);
  const hit = hits?.[0];
  let kids = ((hit?.pickup_code_students ?? []) as { student_id: string }[]).map((s) => s.student_id);
  if (hit && hit.valid_date !== dates[0] && kids.length) {
    const { data: late } = await db.from("church_checkins").select("child_id, service_sessions!inner(date)").in("child_id", kids).is("released_at", null).eq("service_sessions.date", hit.valid_date);
    kids = [...new Set((late ?? []).map((l) => l.child_id as string))];
  }
  if (!hit || !kids.length) {
    const next = afterWrongCode((dev?.code_failures as number | undefined) ?? 0, now);
    await db.from("devices").update({ code_failures: next.failures, code_locked_until: next.lockedUntil?.toISOString() ?? null }).eq("id", device.id);
    await audit(db, device, "refused.code", { actor_id: ctx.staffId });
    if (!next.lockedUntil) return { result: "invalid", error: "That code isn't valid today. Don't release the child on a name: ask the parent to send a new code." };
    await notify(ctx, "code_lock", `Pickup codes on ${device.name} locked at ${friendlyTime(now, device.school.timezone)} after 5 wrong codes. They open again in 15 minutes.`, `code-lock:${device.id}:${now.toISOString().slice(0, 16)}`);
    return { result: "invalid", error: CODE_LOCKED };
  }
  if (dev?.code_failures) await db.from("devices").update({ code_failures: 0 }).eq("id", device.id);
  return open(ctx, "code", kids, null, { id: hit.id as string, name: hit.person_name as string });
}

/** Forgot their card: a code goes to the WhatsApp number on their own record. */
async function phoneCode(ctx: Ctx, raw: string, send: OtpSender): Promise<PickupAnswer> {
  const { db, device, now } = ctx;
  const here = device.school.id;
  const phone = normaliseNgPhone(raw);
  if (!phone) return { result: "invalid", error: "Enter the 11-digit number, starting with 0." };
  if (!(await checkRateLimitShared(`church-phone:${device.id}`, { max: 40, windowMs: 60 * 60_000 })).ok) return { result: "invalid", error: "Too many numbers tried on this tablet. Wait a while, or use a card." };
  const { data: parents } = await db.from("guardians").select("id").eq("school_id", here).eq("phone", phone);
  const ids = (parents ?? []).map((g) => g.id as string);
  const { data: found } = await db.from("pickup_people").select(`${PERSON}, pickup_people_students(student_id)`).eq("school_id", here)
    .or(ids.length ? `phone.eq.${phone},guardian_id.in.(${ids.join(",")})` : `phone.eq.${phone}`);
  const people = (found ?? []) as unknown as (Person & { pickup_people_students: { student_id: string }[] })[];
  if (!people.length) {
    await audit(db, device, "refused.phone", { actor_id: ctx.staffId });
    return { result: "invalid", error: "This number isn't on any family here. Don't release the child on a name: call the other parent or the children's church head." };
  }
  // Someone stopped anywhere isn't let in by another record with the same phone.
  const stopped = people.find((p) => p.status === "revoked");
  if (stopped) return refuse(ctx, "stopped", { person: stopped });
  const active = people.filter((p) => p.status === "active");
  const person = active.find((p) => p.guardian_id) ?? active[0];
  const children = [...new Set(active.flatMap((p) => p.pickup_people_students.map((s) => s.student_id)))];
  if (!person || !children.length) return refuse(ctx, "not_linked", { person: people[0] });
  if (!(await checkRateLimitShared(`church-otp:${here}:${phone}`, { max: 4, windowMs: 15 * 60_000 })).ok) return { result: "invalid", error: "Four codes have gone to this phone already. Wait 15 minutes, or call the other parent." };

  const id = randomUUID();
  const otp = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { error } = await db.from("church_pickups").insert({
    id, school_id: here, device_id: device.id, worker_session: ctx.worker, method: "otp", person_id: person.id, children,
    otp_hash: hashOtp(id, otp), expires_at: new Date(now.getTime() + OTP_MS).toISOString(),
  });
  if (error) throw new Error(`pickup code (${error.code})`);
  if (!(await send(phone, otp).catch(() => false))) return { result: "invalid", error: "The code couldn't be sent. Call the other parent or the children's church head." };
  return { result: "sent", pickup: id, to: phoneTail(phone) };
}

/* ------------------------------------------------------------------ Do not release */

async function notify(ctx: Ctx, kind: "pickup_denied" | "code_lock", message: string, dedupe_key: string) {
  const { error } = await ctx.db.from("notifications").insert({ school_id: ctx.device.school.id, kind, message, dedupe_key });
  if (error && error.code !== "23505") console.error("church pickup notice", error.code);
}

async function refuse(ctx: Ctx, reason: RefusedReason, o: { person?: Person | null; uid?: string | null }): Promise<PickupAnswer> {
  const { db, device, now } = ctx;
  await audit(db, device, `refused.${reason}`, { actor_id: ctx.staffId, person_id: o.person?.id ?? null, details: o.uid ? { card: o.uid.slice(-4) } : {} });
  const where = `at ${device.name}, ${friendlyTime(now, device.school.timezone)}. No child was released.`;
  const who = o.person?.name;
  const message = {
    unknown: `A card or pass Tapin doesn't know was used for pickup ${where}`,
    blocked: `${who}'s blocked card was used for pickup ${where}`,
    stopped: `${who}, who may no longer collect children, came to pick up ${where}`,
    not_linked: `${who ?? "Someone"} came to pick up but has no child checked in here ${where}`,
    mismatch: `${who ? `${who} came to pick up and the` : "The"} wristband code didn't match ${where}`,
  }[reason];
  await notify(ctx, "pickup_denied", message, `church-refused:${reason}:${o.person?.id ?? o.uid ?? device.id}:${now.toISOString().slice(0, 15)}`); // once in 10 minutes
  return { result: "refused", reason };
}

/* ------------------------------------------------------------------ Release */

/** Releases the children and queues the parents' WhatsApp. */
export async function releaseChildren(db: Db, device: KioskDevice, req: ReleaseRequest, at: Date): Promise<ReleaseAnswer> {
  const { data, error } = await db.rpc("church_release", {
    p_school: device.school.id, p_device: device.id, p_worker: req.worker, p_pickup: req.pickup, p_uid: req.uid, p_at: at.toISOString(), p_offline: req.offline, p_items: req.items,
  });
  if (error) throw new Error(`church release (${error.code})`);
  const out = data as { result: ReleaseAnswer["result"]; person_id: string | null; code_id: string | null; children: { child_id: string; state: "released" | "again" | "gone" | "not_linked" | "wrong_code"; checkin_id?: string; family_id?: string }[] };
  if (out.result !== "ok") return { result: out.result };
  await markCollected(db, device.school.id, out.children.filter((c) => c.state === "released").map((c) => c.child_id), at);
  await queueCollected(db, device, out, at).catch((e) => console.error("church pickup message", (e as Error).message));
  return { result: "ok", children: out.children.map(({ child_id, state }) => ({ child_id, state })) };
}

async function queueCollected(db: Db, device: KioskDevice, out: { person_id: string | null; code_id: string | null; children: { child_id: string; state: string; checkin_id?: string; family_id?: string }[] }, at: Date) {
  const gone = out.children.filter((c) => c.state === "released");
  if (!gone.length) return;
  const families = [...new Set(gone.map((c) => c.family_id!))];
  const [{ data: names }, { data: parents }, { data: person }, { data: code }] = await Promise.all([
    db.from("students").select("id, first_name").in("id", gone.map((c) => c.child_id)),
    db.from("guardians").select("id, family_id, phone").eq("school_id", device.school.id).in("family_id", families),
    out.person_id ? db.from("pickup_people").select("name").eq("id", out.person_id).maybeSingle() : Promise.resolve({ data: null }),
    out.code_id ? db.from("pickup_codes").select("person_name, source").eq("id", out.code_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const by = (person?.name as string | undefined) ?? (code ? (code.source === "whatsapp" ? "someone with your one-day code" : (code.person_name as string)) : "someone whose card is no longer linked");
  const nameOf = new Map((names ?? []).map((n) => [n.id as string, n.first_name as string]));
  const time = friendlyTime(at, device.school.timezone);
  const rows = families.flatMap((family) => {
    const mine = gone.filter((c) => c.family_id === family);
    const vars = { "1": listNames(mine.map((c) => nameOf.get(c.child_id) ?? "Your child")), "2": by, "3": time };
    return (parents ?? []).filter((p) => p.family_id === family).map((p) => ({
      school_id: device.school.id, guardian_id: p.id as string, phone: p.phone as string, type: "church_pickup", vars,
      message: `Tapin: ${vars["1"]} ${mine.length > 1 ? "were" : "was"} collected by ${vars["2"]} at ${vars["3"]}. Please contact the church if this is wrong.`,
      dedupe_key: `church_pickup:${mine.map((c) => c.checkin_id).sort()[0]}:${p.id}`,
    }));
  });
  if (!rows.length) return;
  const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (error) console.error("church pickup message", error.code);
  if (!whatsappTemplateFor("church_pickup")) console.warn("WHATSAPP_TEMPLATE_CHURCH_PICKUP is not set: pickup messages go by SMS, or not at all.");
}
