/**
 * The kiosk's own copy of the school's cards and photos, so a tap shows the person at once, before (and without)
 * the server. Kept in the browser's Cache Storage, which survives restarts:
 * - "/kiosk/roster": the card list from /api/kiosk/roster (with its ETag);
 * - "/kiosk/photo/<path>": each photo, shrunk on the device to at most 600×800 WebP (~40–60 KB).
 * The server still decides every tap; this only makes the first screen instant.
 */
import { cardKey, normaliseUid } from "@/lib/nfc";
import type { RosterEntry } from "@/app/api/kiosk/roster/route";

export type { RosterEntry };
type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

const CACHE = "tapin-kiosk-roster-v1";
const ROSTER_KEY = "/kiosk/roster";
const photoKey = (path: string) => `/kiosk/photo/${encodeURIComponent(path)}`;
const PHOTO_W = 600;
const PHOTO_H = 800;
/** Recently shown photos stay decoded in memory, so showing them again costs nothing. */
const DECODED_MAX = 80;

let byUid = new Map<string, RosterEntry>();
let byKey = new Map<string, RosterEntry | null>(); // misread fallback; null = more than one card shares the key
let etag: string | null = null;
const objectUrls = new Map<string, string>(); // photo path -> object URL (most recent last)
let progress = { saved: 0, total: 0, syncing: false };
const listeners = new Set<() => void>();

function setRoster(entries: RosterEntry[]) {
  byUid = new Map(entries.map((e) => [e.uid, e]));
  byKey = new Map();
  for (const e of entries) {
    const k = cardKey(e.uid);
    if (k === e.uid) continue;
    byKey.set(k, byKey.has(k) ? null : e);
  }
}

async function cache(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(CACHE);
  } catch {
    return null; // private window / storage blocked: the kiosk still works, just through the server
  }
}

function emit(p: Partial<typeof progress>) {
  progress = { ...progress, ...p };
  for (const l of listeners) l();
}

/** Photo download progress, for the kiosk settings panel. */
export function subscribeRoster(cb: () => void) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
export const rosterProgress = () => progress;
export const rosterSize = () => byUid.size;

/** The person on this card, from the device's copy. A misread card (see cardKey) matches only if unique. */
export function lookupCard(raw: string): RosterEntry | null {
  const uid = normaliseUid(raw);
  if (!uid) return null;
  const hit = byUid.get(uid);
  if (hit) return hit;
  const k = cardKey(uid);
  return k === uid ? null : byKey.get(k) ?? null;
}

/** Loads the saved roster at start-up (no network). */
export async function loadRoster(): Promise<number> {
  const c = await cache();
  const res = await c?.match(ROSTER_KEY).catch(() => undefined);
  if (!res) return 0;
  try {
    const body = (await res.json()) as { entries: RosterEntry[]; etag?: string | null };
    setRoster(body.entries ?? []);
    etag = body.etag ?? null;
  } catch {
    // a damaged copy is replaced on the next sync
  }
  return byUid.size;
}

/** Fetches the roster if it changed, then any photos the device doesn't have yet (a few at a time). */
export async function syncRoster(fetcher: Fetcher): Promise<void> {
  if (progress.syncing) return;
  emit({ syncing: true });
  try {
    const res = await fetcher("/api/kiosk/roster", etag ? { headers: { "If-None-Match": etag } } : undefined);
    if (res.status === 200) {
      const body = (await res.json()) as { entries: RosterEntry[] };
      etag = res.headers.get("ETag");
      setRoster(body.entries ?? []);
      const c = await cache();
      await c?.put(ROSTER_KEY, new Response(JSON.stringify({ entries: body.entries, etag }), { headers: { "Content-Type": "application/json" } })).catch(() => {});
    } else if (res.status !== 304) {
      return;
    }
    await syncPhotos(fetcher, [...byUid.values()].map((e) => e.photo));
  } catch {
    // offline: keep what the device has
  } finally {
    emit({ syncing: false });
  }
}

/** Keeps exactly these photos on the device: downloads the missing ones, deletes any that are no longer wanted. */
export async function syncPhotos(fetcher: Fetcher, photos: (string | null)[]) {
  const c = await cache();
  if (!c) return;
  const wanted = new Set(photos.filter((p): p is string => !!p));
  const keys = await c.keys();
  const have = new Set<string>();
  for (const req of keys) {
    const path = new URL(req.url).pathname;
    if (!path.startsWith("/kiosk/photo/")) continue;
    const photo = decodeURIComponent(path.slice("/kiosk/photo/".length));
    if (wanted.has(photo)) have.add(photo);
    else await c.delete(req); // replaced or removed photos
  }
  const missing = [...wanted].filter((p) => !have.has(p));
  emit({ saved: have.size, total: wanted.size });
  for (let i = 0; i < missing.length; i += 20) {
    const batch = missing.slice(i, i + 20);
    const res = await fetcher("/api/kiosk/photos", { method: "POST", body: JSON.stringify({ paths: batch }) });
    if (!res.ok) return;
    const { urls } = (await res.json()) as { urls: Record<string, string> };
    // Three downloads at a time, so the morning's taps keep the network.
    const queue = Object.entries(urls);
    await Promise.all([0, 1, 2].map(async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const [path, url] = item;
        const small = await shrink(url).catch(() => null);
        if (small) {
          await c.put(photoKey(path), new Response(small, { headers: { "Content-Type": small.type || "image/webp" } })).catch(() => {});
          emit({ saved: progress.saved + 1 });
        }
      }
    }));
  }
}

/** Downloads a photo, crops it to 3:4 and shrinks it to 600×800 (WebP, or JPEG where WebP can't be made). */
async function shrink(url: string): Promise<Blob | null> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) return null;
  const bitmap = await createImageBitmap(await res.blob());
  // Crop to the screen's 3:4 portrait (centred across, keeping the top where the face usually is), then scale down.
  const target = PHOTO_W / PHOTO_H;
  let sw = bitmap.width;
  let sh = bitmap.height;
  if (sw / sh > target) sw = Math.round(sh * target);
  else sh = Math.round(sw / target);
  const sx = Math.round((bitmap.width - sw) / 2);
  const sy = Math.round((bitmap.height - sh) * 0.2);
  const scale = Math.min(1, PHOTO_W / sw);
  const w = Math.round(sw * scale);
  const h = Math.round(sh * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")?.drawImage(bitmap, sx, sy, sw, sh, 0, 0, w, h);
  bitmap.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.78));
  return blob ?? new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.8));
}

/**
 * A ready-to-show URL for a person's photo from the device's copy, decoded so it paints at once.
 * Null when the photo hasn't been saved yet (the screen shows the silhouette, and the server's photo follows).
 */
export async function localPhoto(path: string | null): Promise<string | null> {
  if (!path) return null;
  const known = objectUrls.get(path);
  if (known) {
    objectUrls.delete(path);
    objectUrls.set(path, known); // most recently used
    return known;
  }
  const c = await cache();
  const res = await c?.match(photoKey(path)).catch(() => undefined);
  if (!res) return null;
  const url = URL.createObjectURL(await res.blob());
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {});
  objectUrls.set(path, url);
  while (objectUrls.size > DECODED_MAX) {
    const [oldest, old] = objectUrls.entries().next().value as [string, string];
    objectUrls.delete(oldest);
    URL.revokeObjectURL(old);
  }
  return url;
}

/** Forgets everything (the kiosk was disconnected). */
export async function clearRoster() {
  setRoster([]);
  etag = null;
  for (const u of objectUrls.values()) URL.revokeObjectURL(u);
  objectUrls.clear();
  try {
    await caches.delete(CACHE);
  } catch {
    // nothing saved
  }
  emit({ saved: 0, total: 0 });
}

/**
 * Students on this device whose name or admission number matches, for "No card?" at the kiosk. Instant, offline.
 * Admission numbers that start with the query come first, then names that contain every word typed.
 */
export function searchRoster(query: string, limit = 6): RosterEntry[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const words = q.split(/\s+/);
  const seen = new Set<string>();
  const byNumber: RosterEntry[] = [];
  const byName: RosterEntry[] = [];
  for (const e of byUid.values()) {
    if (e.type !== "student" || seen.has(e.id)) continue;
    const no = (e.idNo ?? "").toLowerCase();
    const name = e.name.toLowerCase();
    if (no && no.startsWith(q)) { byNumber.push(e); seen.add(e.id); }
    else if (words.every((w) => name.includes(w))) { byName.push(e); seen.add(e.id); }
  }
  byName.sort((a, b) => a.name.localeCompare(b.name));
  return [...byNumber, ...byName].slice(0, limit);
}

/** A student on this device by their id (the one picked in "No card?"). */
export function lookupStudent(id: string): RosterEntry | null {
  for (const e of byUid.values()) if (e.type === "student" && e.id === id) return e;
  return null;
}
