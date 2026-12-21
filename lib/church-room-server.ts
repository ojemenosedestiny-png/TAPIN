import { isAdminRole } from "@/lib/auth/roles";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SchoolUser } from "@/lib/auth/session";
import { ageInMonths, ageText, type Room } from "@/lib/church";
import { CALL_WORDS, collectState, type Call, type CallReason, type RoomView } from "@/lib/church-room";
import { schoolHas } from "@/lib/plans";
import { PHOTO_BUCKET, PHOTO_URL_TTL } from "@/lib/photos";
import { fetchAllPages } from "@/lib/reports";
import { localDate } from "@/lib/time";
import { whatsappTemplateFor } from "@/lib/termii";

type Db = SupabaseClient;

/** How long after a service its children still count as here, if nobody released them. */
const STILL_HERE_MS = 6 * 3_600_000;

/** Services with children here now: check-in open, or over in the last six hours. */
export async function liveSessions(db: Db, schoolId: string, now: Date) {
  const { data, error } = await db.from("service_sessions").select("id, name, ends_at").eq("school_id", schoolId)
    .or(`status.eq.open,ends_at.gt.${new Date(now.getTime() - STILL_HERE_MS).toISOString()}`).order("starts_at");
  if (error) throw new Error(`live services (${error.code})`);
  return (data ?? []) as { id: string; name: string; ends_at: string }[];
}

type Row = { id: string; session_id: string; child_id: string; room_id: string | null; code: string };

/** Each child still in, once (their latest check-in, if a first service never released them). */
export async function childrenInside(db: Db, sessionIds: string[]): Promise<Row[]> {
  if (!sessionIds.length) return [];
  const rows = await fetchAllPages<Row>((a, b) => db.from("church_checkins").select("id, session_id, child_id, room_id, code")
    .in("session_id", sessionIds).is("released_at", null).order("checked_in_at", { ascending: false }).order("id").range(a, b));
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.child_id) && seen.add(r.child_id));
}

/** The rooms this person may open. `only` is what the database checks every action against: null for an admin (any room). */
export async function roomsFor(db: Db, user: Pick<SchoolUser, "id" | "role" | "schoolId">): Promise<{ rooms: Room[]; only: string[] | null }> {
  const [{ data, error }, { data: leads, error: e2 }] = await Promise.all([
    db.from("rooms").select("id, name, min_age_months, max_age_months, capacity").eq("school_id", user.schoolId).order("min_age_months").order("name"),
    db.from("room_leaders").select("room_id").eq("school_id", user.schoolId).eq("user_id", user.id),
  ]);
  if (error || e2) throw new Error(`rooms (${(error ?? e2)!.code})`);
  const rooms = (data ?? []) as Room[];
  if (isAdminRole(user.role)) return { rooms, only: null };
  const only = (leads ?? []).map((l) => l.room_id as string);
  return { rooms: rooms.filter((r) => only.includes(r.id)), only };
}

// A new signed link on every refresh would make a phone download every photo again each time.
const links = new Map<string, { url: string; until: number }>();
async function photoLinks(db: Db, paths: string[], now: number): Promise<Map<string, string>> {
  for (const [k, v] of links) if (v.until <= now) links.delete(k);
  const missing = paths.filter((p) => !links.has(p));
  if (missing.length) {
    const { data } = await db.storage.from(PHOTO_BUCKET).createSignedUrls(missing, PHOTO_URL_TTL);
    for (const d of data ?? []) if (d.path && d.signedUrl) links.set(d.path, { url: d.signedUrl, until: now + (PHOTO_URL_TTL * 1000) / 2 });
  }
  return new Map(paths.flatMap((p) => (links.has(p) ? [[p, links.get(p)!.url] as const] : [])));
}

type Kid = { id: string; first_name: string; date_of_birth: string | null; photo_url: string | null; consent_at: string | null; allergy_note: string | null; medical_note: string | null };
type CallRow = Omit<Call, "at"> & { checkin_id: string; created_at: string };
const none = { data: [] as unknown[], error: null };

/** One room, live. The caller has checked that this person may open it (roomsFor). */
export async function roomView(db: Db, church: { id: string; timezone: string }, roomId: string, now = new Date()): Promise<RoomView> {
  const [sessions, { data: rooms, error }] = await Promise.all([
    liveSessions(db, church.id, now),
    db.from("rooms").select("id, name, capacity").eq("school_id", church.id).order("min_age_months").order("name"),
  ]);
  if (error) throw new Error(`rooms (${error.code})`);
  const inside = await childrenInside(db, sessions.map((s) => s.id));
  const mine = inside.filter((r) => r.room_id === roomId);
  const loose = inside.filter((r) => !r.room_id);
  const [kids, names, calls] = await Promise.all([
    mine.length ? db.from("students").select("id, first_name, date_of_birth, photo_url, consent_at, allergy_note, medical_note").eq("school_id", church.id).in("id", mine.map((r) => r.child_id)) : none,
    loose.length ? db.from("students").select("id, first_name").eq("school_id", church.id).in("id", loose.map((r) => r.child_id)) : none,
    mine.length ? db.from("parent_calls").select("id, checkin_id, reason, created_at, sent_at, seen_at, failed_at").in("checkin_id", mine.map((r) => r.id)).is("arrived_at", null).order("created_at", { ascending: false }) : none,
  ]);
  const failed = kids.error ?? names.error ?? calls.error;
  if (failed) throw new Error(`room (${failed.code})`);
  const kidOf = new Map((kids.data as Kid[]).map((k) => [k.id, k]));
  const nameOf = new Map((names.data as Kid[]).map((k) => [k.id, k.first_name]));
  const photos = await photoLinks(db, [...kidOf.values()].flatMap((k) => (k.consent_at && k.photo_url ? [k.photo_url] : [])), now.getTime());
  const callOf = new Map<string, Call>();
  for (const c of calls.data as CallRow[]) {
    if (!callOf.has(c.checkin_id)) callOf.set(c.checkin_id, { id: c.id, reason: c.reason, at: c.created_at, sent_at: c.sent_at, seen_at: c.seen_at, failed_at: c.failed_at });
  }
  const today = localDate(now, church.timezone);
  const endOf = new Map(sessions.map((s) => [s.id, s.ends_at]));
  return {
    services: sessions.filter((s) => Date.parse(s.ends_at) > now.getTime() || inside.some((r) => r.session_id === s.id)).map(({ name, ends_at }) => ({ name, ends_at })),
    rooms: (rooms ?? []).map((r) => ({ id: r.id as string, name: r.name as string, capacity: r.capacity as number, inside: inside.filter((i) => i.room_id === r.id).length })),
    children: mine.flatMap((r) => {
      const k = kidOf.get(r.child_id);
      if (!k) return [];
      return [{
        checkin: r.id, first: k.first_name, code: r.code, photo: (k.consent_at && k.photo_url && photos.get(k.photo_url)) || null,
        age: k.date_of_birth ? ageText(ageInMonths(k.date_of_birth, today)) : null,
        allergy: k.allergy_note, medical: k.medical_note, state: collectState(endOf.get(r.session_id)!, now), call: callOf.get(r.id) ?? null,
      }];
    }).sort((a, b) => a.first.localeCompare(b.first) || a.code.localeCompare(b.code)),
    unplaced: loose.map((r) => ({ checkin: r.id, first: nameOf.get(r.child_id) ?? "", code: r.code })).sort((a, b) => a.first.localeCompare(b.first)),
  };
}

/** The church has the hall screen and has made its link, so a call can go there too. */
export async function hallReady(db: Db, schoolId: string): Promise<boolean> {
  const [on, { data }] = await Promise.all([schoolHas(db, schoolId, "hall_screen"), db.from("church_hall_settings").select("school_id").eq("school_id", schoolId).maybeSingle()]);
  return on && !!data;
}

/** Records the call and queues it to every parent of the child. "gone": collected, or not in a room this person leads. */
export async function callParent(db: Db, schoolId: string, userId: string, only: string[] | null, checkin: string, reason: CallReason, hall = false): Promise<"ok" | "wait" | "gone"> {
  const { data, error } = await db.rpc("church_call_parent", { p_school: schoolId, p_checkin: checkin, p_reason: reason, p_user: userId, p_rooms: only, p_hall: hall });
  if (error) throw new Error(`parent call (${error.code})`);
  const out = data as { result: "ok" | "wait" | "gone"; call: string; child_id: string; family_id: string; room_id: string | null };
  if (out.result !== "ok") return out.result;
  const [{ data: child }, { data: room }, { data: parents }, { data: church }] = await Promise.all([
    db.from("students").select("first_name").eq("id", out.child_id).single(),
    out.room_id ? db.from("rooms").select("name").eq("id", out.room_id).maybeSingle() : Promise.resolve({ data: null }),
    db.from("guardians").select("id, phone").eq("school_id", schoolId).eq("family_id", out.family_id),
    db.from("schools").select("name").eq("id", schoolId).single(),
  ]);
  const vars = {
    "1": (room?.name ?? church?.name ?? "the children's church") as string,
    "2": (child?.first_name ?? "Your child") as string,
    "3": CALL_WORDS[reason],
    call: out.call, // how "Sent" and "Seen" find their way back
  };
  const rows = (parents ?? []).filter((p) => p.phone).map((p) => ({
    school_id: schoolId, guardian_id: p.id as string, phone: p.phone as string, type: "church_call", vars,
    message: `Tapin: please come to ${vars["1"]}. ${vars["2"]} needs you (${vars["3"]}).`, dedupe_key: `church_call:${out.call}:${p.id}`,
  }));
  const { error: e } = rows.length ? await db.from("sms_logs").insert(rows) : { error: { code: "no parent" } };
  if (e) {
    // The leader must know at once that nobody was told.
    console.error("parent call message", e.code);
    await db.from("parent_calls").update({ failed_at: new Date().toISOString() }).eq("id", out.call);
  }
  if (!whatsappTemplateFor("church_call")) console.warn("WHATSAPP_TEMPLATE_CHURCH_CALL is not set: calls to parents go by SMS, or not at all.");
  return "ok";
}
