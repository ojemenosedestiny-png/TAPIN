/**
 * Moments: a few private photos a day; each parent sees only their own child clearly. Shared rules; the image work
 * and storage are in moments-server.ts. No face recognition: the teacher taps each child's face.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const MOMENTS_BUCKET = "moments";
export type MomentPlace = "classroom" | "sports" | "lunch" | "assembly" | "trip" | "other";
export const MOMENT_PLACES: readonly MomentPlace[] = ["classroom", "sports", "lunch", "assembly", "trip", "other"];
export const PLACE_LABEL: Record<MomentPlace, string> = {
  classroom: "Classroom", sports: "Sports field", lunch: "Lunch", assembly: "Assembly", trip: "School trip", other: "Somewhere else",
};
/** Never allowed, whatever the school sets. */
export const BLOCKED_PLACES = ["toilets", "changing rooms", "the sick bay"] as const;

/** Longest side of a stored photo, in pixels. */
export const MAX_SIDE = 1600;
/** How long a parent's view link works. */
export const VIEW_LINK_MS = 5 * 60_000;
/** How long the unblurred original is kept (for the teacher to fix tags). */
export const ORIGINAL_KEEP_MS = 24 * 60 * 60_000;

export type MomentsSettings = { perClassPerDay: number; who: "teachers" | "teachers_and_admins"; keepDays: number };
export const DEFAULT_MOMENTS: MomentsSettings = { perClassPerDay: 3, who: "teachers", keepDays: 30 };

/** A tag: the face's centre and radius, as fractions (radius of the shorter side). */
export type Tag = { x: number; y: number; r: number };
export function tagCircle(t: Tag, width: number, height: number) {
  return { cx: Math.round(t.x * width), cy: Math.round(t.y * height), r: Math.max(8, Math.round(t.r * Math.min(width, height))) };
}
/** Strong enough that an untagged face can't be recognised. */
export function blurSigma(width: number, height: number): number {
  return Math.max(25, Math.round(Math.min(width, height) / 20));
}

// ------------------------------------------------------------------ the parent's 5-minute link

function key(): string {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return `moments-view:${k}`;
}
const mac = (payload: string) => createHmac("sha256", key()).update(payload).digest("base64url");

/** A link to one child's copy, for one guardian, working for five minutes. */
export function signView(momentId: string, studentId: string, guardianId: string, now = Date.now()): string {
  const e = now + VIEW_LINK_MS;
  const s = mac(`${momentId}.${studentId}.${guardianId}.${e}`);
  return `/api/moments/view?m=${momentId}&s=${studentId}&g=${guardianId}&e=${e}&sig=${s}`;
}
export function verifyView(q: { m: string; s: string; g: string; e: string; sig: string }, now = Date.now()): boolean {
  const e = Number(q.e);
  if (!Number.isFinite(e) || e < now || e > now + VIEW_LINK_MS + 60_000) return false;
  if (![q.m, q.s, q.g].every((v) => /^[0-9a-f-]{36}$/i.test(v))) return false;
  const want = Buffer.from(mac(`${q.m}.${q.s}.${q.g}.${e}`));
  const got = Buffer.from(q.sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** "Ngozi · 18 Jan 2027": discourages forwarding. */
export function watermarkText(guardianName: string, at: Date, tz = "Africa/Lagos"): string {
  const first = guardianName.trim().split(/\s+/)[0] || "Parent";
  const date = new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: tz }).format(at);
  return `${first} · ${date} · TapIn`;
}
