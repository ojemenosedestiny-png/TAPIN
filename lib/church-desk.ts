/**
 * The children's check-in desk (the /kiosk screen of a church). Pure helpers shared by the tablet and the server,
 * unit tested: which service is on, and pickup codes the tablet can make with no internet.
 */
import { ageInMonths, roomForAge, type Room } from "@/lib/church";
import { localDate, localTime } from "@/lib/time";

export type DeskService = { id: string; name: string; weekday: number | null; on_date: string | null; checkin_opens_at: string; starts_at: string; ends_at: string };
/** A family card: the parent's (or collector's) first name and the children they may bring. */
export type DeskPerson = {
  /** The card's number, or the hash of a QR pass: someone with both is listed twice. */
  uid: string; first: string; children: string[];
  /** Passes only: when it ends. Null for one that lasts. */
  until?: string | null;
};
/** A card number, or a pass's hash. */
export const CARD_OR_PASS = /^(?:[0-9A-F]{8,20}|[0-9a-f]{64})$/;
/** allergy is only yes or no: the note itself is for the room's leader. */
export type DeskChild = { id: string; first: string; dob: string | null; family: string; allergy: boolean; photo: string | null };
export type DeskData = {
  timezone: string; desk: number | null; print: boolean; parent_tag: boolean;
  services: DeskService[]; rooms: Room[]; people: DeskPerson[]; children: DeskChild[];
};
export type DeskSession = { id: string; service_id: string | null; date: string; status: "open" | "closed" };
export type DeskIn = { session_id: string; child: string; family: string; code: string; room: string | null };
export type DeskStatus = { name: string; logo_url: string | null; device: string; timezone: string; sessions: DeskSession[]; in: DeskIn[] };

/** One child's check-in, as sent to the server (and saved on the tablet while it's offline). */
export type CheckinItem = { child_id: string; client_id: string; code: string };
export type CheckinRequest = { service_id: string; date: string; uid: string; at: string; printed: boolean; items: CheckinItem[] };
export type CheckinState = "new" | "already" | "recoded" | "code_changed" | "not_linked";
export type CheckinResult =
  | { result: "ok"; service: string; children: { child_id: string; state: CheckinState; code?: string; room_id?: string | null; family_id?: string }[] }
  | { result: "unknown" | "blocked" | "closed" | "ended" };

/* ------------------------------------------------------------------ which service */

const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const dayBefore = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay() || 7;

export type CurrentService = { service: DeskService; date: string; session: DeskSession | null; opensIn: number; startsIn: number; endsIn: number };

/** Every service today (and last night's, for a vigil), with the minutes until it opens, starts and ends. */
function timeline(services: readonly DeskService[], sessions: readonly DeskSession[], now: Date, tz: string): CurrentService[] {
  const today = localDate(now, tz);
  const clock = mins(localTime(now, tz));
  const out: CurrentService[] = [];
  for (const date of [dayBefore(today), today]) {
    const at = clock + (date === today ? 0 : 1440);
    for (const s of services) {
      const session = sessions.find((x) => x.service_id === s.id && x.date === date) ?? null;
      if (!session && s.on_date !== date && s.weekday !== weekdayOf(date)) continue;
      const ends = mins(s.ends_at) + (s.ends_at < s.starts_at ? 1440 : 0);
      out.push({ service: s, date, session, opensIn: mins(s.checkin_opens_at) - at, startsIn: mins(s.starts_at) - at, endsIn: ends - at });
    }
  }
  return out;
}

/**
 * Services taking check-ins now, the likeliest first. Worked out on the tablet, so it's right with no internet; what
 * the church did by hand (opened early, closed) counts as soon as the tablet hears of it. When one service is ending
 * as check-in opens for the next, the next one comes first once it is closer to starting than the other is to its start.
 */
export function currentServices(services: readonly DeskService[], sessions: readonly DeskSession[], now: Date, tz: string): CurrentService[] {
  return timeline(services, sessions, now, tz)
    .filter((c) => c.endsIn > 0 && (c.session ? c.session.status === "open" : c.opensIn <= 0))
    .sort((a, b) => Math.abs(a.startsIn) - Math.abs(b.startsIn) || a.service.name.localeCompare(b.service.name));
}

/** The next service later today whose check-in hasn't opened. */
export function nextService(services: readonly DeskService[], sessions: readonly DeskSession[], now: Date, tz: string): CurrentService | null {
  return timeline(services, sessions, now, tz)
    .filter((c) => c.opensIn > 0 && c.session?.status !== "closed" && c.session?.status !== "open")
    .sort((a, b) => a.opensIn - b.opensIn)[0] ?? null;
}

export function childRoom(rooms: readonly Room[], dob: string | null, date: string): Room | null {
  return dob ? roomForAge(rooms, ageInMonths(dob, date)) : null;
}

export type InRow = { child: string; family: string; code: string; room: string | null };

/** Who is checked in to a service: what the server last said, plus check-ins still waiting on this tablet. */
export function whoIsIn(data: Pick<DeskData, "rooms" | "children">, status: Pick<DeskStatus, "sessions" | "in"> | null, queue: readonly CheckinRequest[], service: string, date: string): InRow[] {
  const session = status?.sessions.find((s) => s.service_id === service && s.date === date);
  const rows: InRow[] = (session ? status!.in : []).filter((r) => r.session_id === session!.id).map(({ child, family, code, room }) => ({ child, family, code, room }));
  const here = new Set(rows.map((r) => r.child));
  for (const item of queue.filter((q) => q.service_id === service && q.date === date).flatMap((q) => q.items)) {
    const child = data.children.find((c) => c.id === item.child_id);
    if (!child || here.has(child.id)) continue;
    here.add(child.id);
    rows.push({ child: child.id, family: child.family, code: item.code, room: childRoom(data.rooms, child.dob, date)?.id ?? null });
  }
  return rows;
}

/* ------------------------------------------------------------------ codes */

/** No I, L or O: they look like 1 and 0 on a small wristband. */
export const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ";
export const FAMILY_CODE = /^[A-HJKMNP-Z][0-9][0-9A-HJKMNP-Z]$/;

/**
 * A code nobody at this service has yet, e.g. K47. Every tablet has its own first letter, so two tablets without
 * internet never give two families the same code. 330 families per tablet: K00 to K99, then K0A to K9Z.
 */
export function pickCode(desk: number, used: ReadonlySet<string>, random: () => number = Math.random): string | null {
  const letter = CODE_LETTERS[desk - 1];
  if (!letter) return null;
  for (const last of ["0123456789", CODE_LETTERS]) {
    const free: string[] = [];
    for (let d = 0; d < 10; d++) for (const l of last) if (!used.has(`${letter}${d}${l}`)) free.push(`${letter}${d}${l}`);
    if (free.length) return free[Math.floor(random() * free.length)]!;
  }
  return null;
}

/**
 * The pickup code for each family in this check-in: the one the family already has at this service, or a new one.
 * Null when the tablet can't make one (it has no letter of its own, or all 330 are used).
 */
export function familyCodes(families: readonly string[], rows: readonly InRow[], desk: number | null, issued: readonly string[], random: () => number = Math.random): Map<string, string> | null {
  const used = new Set([...rows.map((r) => r.code), ...issued]);
  const out = new Map<string, string>();
  for (const family of families) {
    if (out.has(family)) continue;
    const code = rows.find((r) => r.family === family)?.code ?? (desk ? pickCode(desk, used, random) : null);
    if (!code) return null;
    used.add(code);
    out.set(family, code);
  }
  return out;
}

/** "Ada", "Ada and Tobi", "Ada, Tobi and Zee". */
export function listNames(names: readonly string[]): string {
  return names.length < 2 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/* ------------------------------------------------------------------ saved while offline */

/** Check-ins waiting to be sent. Ids, card numbers and codes only: never a name. */
export const CHECKIN_QUEUE_KEY = "tapin.church.queue.v1";

export function readQueue(storage: Pick<Storage, "getItem"> | undefined): CheckinRequest[] {
  try {
    const list = JSON.parse(storage?.getItem(CHECKIN_QUEUE_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((r) => r && typeof r.uid === "string" && typeof r.service_id === "string" && Array.isArray(r.items)) : [];
  } catch {
    return [];
  }
}

/**
 * Sends saved check-ins (or releases) oldest first. A child is already in a room, so one is only let go when the server has it or
 * says it can never take it (400, 404, 422): no connection, a switched-off tablet or a busy server all keep it.
 */
export async function sendQueue<T>(queue: readonly T[], send: (r: T) => Promise<number | null>): Promise<{ left: T[]; refused: number }> {
  const left = [...queue];
  let refused = 0;
  while (left.length) {
    const status = await send(left[0]!).catch(() => null);
    if (status === null || !((status >= 200 && status < 300) || [400, 404, 422].includes(status))) break;
    if (status >= 300) refused++;
    left.shift();
  }
  return { left, refused };
}
