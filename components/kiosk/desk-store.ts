"use client";

/**
 * What the check-in desk keeps on the tablet, so it works with no internet:
 * - cards, children, rooms and services, in the same saved copy as the gate's roster (cleared with it);
 * - who is in, as last heard from the server; check-ins waiting to be sent; and every code this tablet gave out.
 * First names only. No surnames, phone numbers or medical notes ever reach the tablet.
 */
import { cardKey, normaliseUid } from "@/lib/nfc";
import { CHECKIN_QUEUE_KEY, readQueue, type CheckinRequest, type DeskData, type DeskPerson, type DeskStatus } from "@/lib/church-desk";
import { RELEASE_QUEUE_KEY, readReleases, type ReleaseRequest } from "@/lib/church-pickup";
import { syncPhotos } from "./roster";

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;
const CACHE = "tapin-kiosk-roster-v1"; // shared with roster.ts: "Disconnect" clears both
const DATA_KEY = "/kiosk/desk";
const STATUS_KEY = "tapin.church.status.v1";
const ISSUED_KEY = "tapin.church.issued.v1";

let etag: string | null = null;
let photosBusy = false;

const cache = async () => {
  try { return typeof caches === "undefined" ? null : await caches.open(CACHE); } catch { return null; }
};

export async function loadDesk(): Promise<DeskData | null> {
  const res = await (await cache())?.match(DATA_KEY).catch(() => undefined);
  try {
    const saved = res ? ((await res.json()) as { data: DeskData; etag: string | null }) : null;
    etag = saved?.etag ?? null;
    return saved?.data ?? null;
  } catch {
    return null; // a damaged copy is replaced on the next sync
  }
}

/** The latest cards, children, rooms and services; null when nothing changed. Throws the Response when refused. */
export async function syncDesk(fetcher: Fetcher): Promise<DeskData | null> {
  const res = await fetcher("/api/church/desk", etag ? { headers: { "If-None-Match": etag } } : undefined);
  if (res.status === 304) return null;
  if (!res.ok) throw res;
  const data = (await res.json()) as DeskData;
  etag = res.headers.get("ETag");
  await (await cache())?.put(DATA_KEY, new Response(JSON.stringify({ data, etag }), { headers: { "Content-Type": "application/json" } })).catch(() => {});
  return data;
}

/** Keeps the children's photos on the tablet (only those with a parent's yes are listed). One round at a time. */
export async function syncDeskPhotos(fetcher: Fetcher, data: DeskData) {
  if (photosBusy) return;
  photosBusy = true;
  try { await syncPhotos(fetcher, data.children.map((c) => c.photo)); } catch { /* offline: next time */ } finally { photosBusy = false; }
}

/** The person whose card this is. A misread card (see cardKey) counts only if it can be just one person. */
export function findPerson(data: DeskData | null, raw: string): DeskPerson | null {
  const uid = normaliseUid(raw);
  if (!uid || !data) return null;
  const hit = data.people.find((p) => p.uid === uid);
  if (hit) return hit;
  const key = cardKey(uid);
  if (key === uid) return null;
  const close = data.people.filter((p) => p.uid !== cardKey(p.uid) && cardKey(p.uid) === key);
  return close.length === 1 ? close[0]! : null;
}

export function loadStatus(): DeskStatus | null {
  try {
    const s = JSON.parse(localStorage.getItem(STATUS_KEY) ?? "null") as DeskStatus | null;
    return s && Array.isArray(s.in) && Array.isArray(s.sessions) ? { ...s, logo_url: null } : null;
  } catch {
    return null;
  }
}
export function saveStatus(s: DeskStatus) {
  try { localStorage.setItem(STATUS_KEY, JSON.stringify({ ...s, logo_url: null })); } catch { /* storage blocked */ }
}

export const loadCheckins = () => { try { return readQueue(localStorage); } catch { return []; } };
/** False when the tablet can't save: the desk must say so, because the check-in exists nowhere else. */
export function saveCheckins(q: readonly CheckinRequest[]): boolean {
  try { localStorage.setItem(CHECKIN_QUEUE_KEY, JSON.stringify(q)); return true; } catch { return false; }
}

export const loadReleases = () => { try { return readReleases(localStorage); } catch { return []; } };
export function saveReleases(q: readonly ReleaseRequest[]): boolean {
  try { localStorage.setItem(RELEASE_QUEUE_KEY, JSON.stringify(q)); return true; } catch { return false; }
}

/** Codes this tablet gave out, per service and day, so it never repeats one, even after a child has left. */
type Issued = Record<string, string[]>;
const readIssued = (): Issued => {
  try { return (JSON.parse(localStorage.getItem(ISSUED_KEY) ?? "{}") as Issued) ?? {}; } catch { return {}; }
};
export const issuedCodes = (service: string, date: string): string[] => readIssued()[`${date}:${service}`] ?? [];
export function rememberCodes(service: string, date: string, codes: readonly string[]) {
  const key = `${date}:${service}`;
  const all = readIssued();
  const kept = Object.entries(all).sort(([a], [b]) => b.localeCompare(a)).slice(0, 12); // the last dozen services
  const next: Issued = { ...Object.fromEntries(kept), [key]: [...new Set([...(all[key] ?? []), ...codes])] };
  try { localStorage.setItem(ISSUED_KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
}

export function forgetDesk() {
  etag = null;
  for (const k of [STATUS_KEY, ISSUED_KEY]) try { localStorage.removeItem(k); } catch { /* nothing saved */ }
}
