import type { SupabaseClient } from "@supabase/supabase-js";
import type { Room } from "@/lib/church";
import { listNames, type CheckinRequest, type CheckinResult, type DeskChild, type DeskData, type DeskIn, type DeskPerson, type DeskService, type DeskSession } from "@/lib/church-desk";
import { fetchAllPages } from "@/lib/reports";
import { friendlyTime, localDate } from "@/lib/time";
import { whatsappTemplateFor } from "@/lib/termii";

type Db = SupabaseClient;
type Church = { id: string; name: string; timezone: string };

/** Everything the tablet keeps so a tapped family card works at once, and with no internet. No surnames, phones or notes. */
export async function deskData(db: Db, church: Church, deviceId: string, print: boolean): Promise<DeskData> {
  const here = church.id;
  const [{ data: desk, error: e1 }, { data: settings }, { data: services, error: e2 }, { data: rooms, error: e3 }, people, links, children] = await Promise.all([
    db.rpc("church_desk_no", { p_device: deviceId }),
    db.from("church_desk_settings").select("parent_tag").eq("school_id", here).maybeSingle(),
    db.from("services").select("id, name, weekday, on_date, checkin_opens_at, starts_at, ends_at").eq("school_id", here).eq("active", true).order("id"),
    db.from("rooms").select("id, name, min_age_months, max_age_months, capacity").eq("school_id", here).order("id"),
    fetchAllPages<{ id: string; name: string; card_uid: string | null; card_blocked: boolean; qr_token_hash: string | null; qr_until: string | null }>((a, b) =>
      db.from("pickup_people").select("id, name, card_uid, card_blocked, qr_token_hash, qr_until").eq("school_id", here).eq("status", "active").or("card_uid.not.is.null,qr_token_hash.not.is.null").order("id").range(a, b)),
    fetchAllPages<{ person_id: string; student_id: string }>((a, b) => db.from("pickup_people_students").select("person_id, student_id").eq("school_id", here).order("person_id").order("student_id").range(a, b)),
    fetchAllPages<{ id: string; first_name: string; date_of_birth: string | null; family_id: string; allergy_note: string | null; photo_url: string | null; consent_at: string | null }>((a, b) =>
      db.from("students").select("id, first_name, date_of_birth, family_id, allergy_note, photo_url, consent_at").eq("school_id", here).eq("status", "active").not("family_id", "is", null).order("id").range(a, b)),
  ]);
  if (e1 || e2 || e3) throw new Error(`desk data (${(e1 ?? e2 ?? e3)!.code})`);
  const known = new Set(children.map((c) => c.id));
  const of = new Map<string, string[]>();
  for (const l of links) if (known.has(l.student_id)) of.set(l.person_id, [...(of.get(l.person_id) ?? []), l.student_id]);
  return {
    timezone: church.timezone, desk: (desk as number | null) ?? null, print, parent_tag: settings?.parent_tag === true,
    services: (services ?? []) as DeskService[], rooms: (rooms ?? []) as Room[],
    people: people.flatMap((p): DeskPerson[] => {
      const who = { first: p.name.trim().split(/\s+/)[0] ?? "", children: of.get(p.id) ?? [] };
      const pass = p.qr_token_hash && (!p.qr_until || Date.parse(p.qr_until) > Date.now());
      return [...(p.card_uid && !p.card_blocked ? [{ uid: p.card_uid, ...who }] : []), ...(pass ? [{ uid: p.qr_token_hash!, ...who, until: p.qr_until }] : [])];
    }),
    children: children.map((c): DeskChild => ({ id: c.id, first: c.first_name, dob: c.date_of_birth, family: c.family_id, allergy: !!c.allergy_note, photo: c.consent_at ? c.photo_url : null })),
  };
}

/**
 * Today's and last night's services, and who is still in: every few seconds, so two desks agree. A child waiting after
 * their service has closed is still in.
 */
export async function deskStatus(db: Db, church: Church, now = new Date()): Promise<{ sessions: DeskSession[]; in: DeskIn[] }> {
  const since = localDate(new Date(now.getTime() - 86_400_000), church.timezone);
  const { data, error } = await db.from("service_sessions").select("id, service_id, date, status").eq("school_id", church.id).gte("date", since);
  if (error) throw new Error(`desk status (${error.code})`);
  const sessions = (data ?? []) as DeskSession[];
  const ids = sessions.map((s) => s.id);
  const rows = ids.length
    ? await fetchAllPages<{ session_id: string; child_id: string; family_id: string; code: string; room_id: string | null }>((a, b) =>
      db.from("church_checkins").select("session_id, child_id, family_id, code, room_id").in("session_id", ids).is("released_at", null).order("id").range(a, b))
    : [];
  return { sessions, in: rows.map((r) => ({ session_id: r.session_id, child: r.child_id, family: r.family_id, code: r.code, room: r.room_id })) };
}

/** Saves the check-ins and queues each family's WhatsApp with its pickup code. */
export async function checkIn(db: Db, church: Church, deviceId: string, req: CheckinRequest, at: Date): Promise<CheckinResult> {
  const { data, error } = await db.rpc("church_check_in", {
    p_school: church.id, p_device: deviceId, p_service: req.service_id, p_date: req.date, p_uid: req.uid, p_at: at.toISOString(), p_printed: req.printed, p_items: req.items,
  });
  if (error) throw new Error(`church check-in (${error.code})`);
  const out = data as CheckinResult & { session_id: string; ends_at: string };
  if (out.result !== "ok") return { result: out.result };
  // A code sent after the service is over helps nobody (the tablet was offline all morning).
  if (Date.now() < Date.parse(out.ends_at)) {
    await queueCodes(db, church, out.session_id, out.children, at).catch((e) => console.error("church check-in message", (e as Error).message));
  }
  return { result: "ok", service: out.service, children: out.children };
}

type Done = Extract<CheckinResult, { result: "ok" }>["children"];

async function queueCodes(db: Db, church: Church, sessionId: string, children: Done, at: Date) {
  const told = children.filter((c) => c.code && (c.state === "new" || c.state === "recoded" || c.state === "code_changed"));
  if (!told.length) return;
  const families = [...new Set(told.map((c) => c.family_id!))];
  const [{ data: names }, { data: rooms }, { data: parents }] = await Promise.all([
    db.from("students").select("id, first_name").in("id", told.map((c) => c.child_id)),
    db.from("rooms").select("id, name").eq("school_id", church.id),
    db.from("guardians").select("id, family_id, phone").eq("school_id", church.id).in("family_id", families),
  ]);
  const nameOf = new Map((names ?? []).map((n) => [n.id as string, n.first_name as string]));
  const roomOf = new Map((rooms ?? []).map((r) => [r.id as string, r.name as string]));
  const time = friendlyTime(at, church.timezone);
  const rows = families.flatMap((family) => {
    const mine = told.filter((c) => c.family_id === family);
    const codes = [...new Set(mine.map((c) => c.code!))];
    return codes.flatMap((code) => {
      const kids = mine.filter((c) => c.code === code);
      const vars = {
        "1": listNames(kids.map((c) => nameOf.get(c.child_id) ?? "Your child")),
        "2": listNames([...new Set(kids.map((c) => (c.room_id && roomOf.get(c.room_id)) || church.name))]),
        "3": time, "4": code,
      };
      return (parents ?? []).filter((p) => p.family_id === family).map((p) => ({
        school_id: church.id, guardian_id: p.id as string, phone: p.phone as string, type: "church_checkin", vars,
        message: `Tapin: ${vars["1"]} checked in to ${vars["2"]} at ${vars["3"]}. Your pickup code is ${vars["4"]}.`,
        dedupe_key: `church_checkin:${sessionId}:${code}:${kids.map((k) => k.child_id).sort()[0]}:${p.id}`,
      }));
    });
  });
  if (!rows.length) return;
  const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (error) console.error("church check-in message", error.code);
  if (!whatsappTemplateFor("church_checkin")) console.warn("WHATSAPP_TEMPLATE_CHURCH_CHECKIN is not set: pickup codes go by SMS, or not at all.");
}
