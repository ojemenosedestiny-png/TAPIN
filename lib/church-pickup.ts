/**
 * Pickup at the children's check-in desk. Pure helpers shared by the tablet and the server, unit tested.
 *
 *   A worker signs in with their staff card and PIN → the collector proves who they are (card, a code sent to their
 *   WhatsApp, QR pass or one-day code) → the worker checks each wristband → Release.
 */
import { childRoom, whoIsIn, type CheckinRequest, type DeskData, type DeskPerson, type DeskStatus } from "@/lib/church-desk";

export type PickupMethod = "card" | "otp" | "qr" | "code";
export type Worker = { id: string; first: string };
export type WorkerAnswer =
  | { result: "ok"; worker: Worker }
  | { result: "pin"; first: string; photo_url: string | null; error?: string }
  | { result: "no"; error: string };

export type PickupChild = { id: string; first: string; code: string; room: string | null; photo: string | null };
/** id is null when the tablet worked it out itself, with no internet. */
export type PickupOffer = { id: string | null; method: PickupMethod; name: string; relationship: string | null; photo_url: string | null; children: PickupChild[] };
export type RefusedReason = "unknown" | "blocked" | "stopped" | "not_linked" | "mismatch";
export type PickupAnswer =
  | { result: "offer"; offer: PickupOffer }
  | { result: "sent"; pickup: string; to: string }
  | { result: "collected"; name: string; by: string | null; time: string }
  | { result: "refused"; reason: RefusedReason }
  | { result: "invalid"; error: string }
  | { result: "signed_out" };

export type ReleaseItem = { child_id: string; code: string };
export type ReleaseRequest = { worker: string; pickup: string | null; uid: string | null; at: string; offline: boolean; items: ReleaseItem[] };
export type ReleaseState = "released" | "again" | "gone" | "not_linked" | "wrong_code";
export type ReleaseAnswer = { result: "ok"; children: { child_id: string; state: ReleaseState }[] } | { result: "signed_out" | "expired" | "refused" };

/** A signed-in worker who hasn't used the tablet for this long must sign in again (the database says the same). */
export const WORKER_IDLE_MS = 20 * 60_000;

/** What the red screen says. Never why, in a way that helps someone try again. */
export const REFUSED_TEXT: Record<RefusedReason, string> = {
  unknown: "This card or pass isn't linked to any child here. Keep the child with you. The church office has been told.",
  blocked: "This card has been blocked. Keep the child with you. The church office has been told.",
  stopped: "This person may not collect children here. Keep the child with you. The church office has been told.",
  not_linked: "No child checked in here is linked to this person. Keep the child with you. The church office has been told.",
  mismatch: "The wristband doesn't match. Keep the child with you and call a leader. The church office has been told.",
};

/** A first-timer's pass is for one service day. */
export const PASS_ENDED = "This pass was for an earlier service. Go back and use their phone number.";

/** "•••• 567": enough to know which phone to look at. */
export const phoneTail = (phone: string) => `•••• ${phone.slice(-3)}`;

/* ------------------------------------------------------------------ with no internet */

/** Children already released on this tablet, still to be sent: no longer in, whatever the server last said. */
export function stillIn<T extends { child: string; code: string }>(rows: readonly T[], releases: readonly ReleaseRequest[]): T[] {
  const gone = new Set(releases.flatMap((r) => r.items.map((i) => `${i.child_id}:${i.code}`)));
  return rows.filter((r) => !gone.has(`${r.child}:${r.code}`));
}

/**
 * Who this card may collect, from what the tablet last heard and its own saved check-ins: used only when the server
 * can't be reached. A child in two services shows once, with the later service's code.
 */
export function offlineOffer(data: DeskData, status: DeskStatus | null, queue: readonly CheckinRequest[], releases: readonly ReleaseRequest[], person: DeskPerson, method: "card" | "qr" = "card"): PickupOffer | null {
  const sessions = status?.sessions ?? [];
  const services = [...new Map([
    ...sessions.filter((s) => s.service_id).map((s) => ({ service: s.service_id!, date: s.date })),
    ...queue.map((q) => ({ service: q.service_id, date: q.date })),
  ].map((s) => [`${s.date}:${s.service}`, s])).values()];
  const starts = new Map(data.services.map((s) => [s.id, s.starts_at]));
  services.sort((a, b) => a.date.localeCompare(b.date) || (starts.get(a.service) ?? "").localeCompare(starts.get(b.service) ?? ""));
  const found = new Map<string, PickupChild>();
  for (const s of services) {
    for (const r of stillIn(whoIsIn(data, status, queue, s.service, s.date), releases)) {
      const c = data.children.find((x) => x.id === r.child);
      if (!c || !person.children.includes(c.id)) continue;
      const room = data.rooms.find((x) => x.id === r.room) ?? childRoom(data.rooms, c.dob, s.date);
      found.set(c.id, { id: c.id, first: c.first, code: r.code, room: room?.name ?? null, photo: c.photo });
    }
  }
  return found.size ? { id: null, method, name: person.first, relationship: null, photo_url: null, children: [...found.values()] } : null;
}

/** Releases waiting to be sent. Ids, card numbers and codes only: never a name. */
export const RELEASE_QUEUE_KEY = "tapin.church.releases.v1";

export function readReleases(storage: Pick<Storage, "getItem"> | undefined): ReleaseRequest[] {
  try {
    const list = JSON.parse(storage?.getItem(RELEASE_QUEUE_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((r) => r && typeof r.worker === "string" && typeof r.at === "string" && Array.isArray(r.items)) : [];
  } catch {
    return [];
  }
}
