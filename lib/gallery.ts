/**
 * The media gallery: albums of event photos and videos, shared with the whole school, one class, or the parents of
 * the children tagged in them. Shared rules here; storage and the image work are in gallery-server.ts.
 */
export const GALLERY_BUCKET = "gallery";
export type Audience = "school" | "class" | "tagged";
export const AUDIENCES: readonly Audience[] = ["school", "class", "tagged"];
export const AUDIENCE_LABEL: Record<Audience, string> = {
  school: "The whole school",
  class: "One class",
  tagged: "Only the parents of children tagged",
};
export const AUDIENCE_HINT: Record<Audience, string> = {
  school: "Every parent at the school sees every photo.",
  class: "Parents of children in the class see every photo.",
  tagged: "Each parent sees only the photos their own child is tagged in.",
};

export const KEEP_MONTHS = [6, 12, 24] as const;
export type KeepMonths = (typeof KEEP_MONTHS)[number];
export const DEFAULT_KEEP_MONTHS: KeepMonths = 12;

/** Photos are shrunk on the phone first; this is the most one may weigh on the way in. */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_ITEMS = 300;
/** Longest side of a stored photo and of a thumbnail, in pixels. */
export const PHOTO_SIDE = 2000;
export const THUMB_SIDE = 480;
export const VIEW_LINK_MS = 5 * 60_000;
export type Variant = "thumb" | "full" | "download";

export const VIDEO_TYPES: Record<string, string> = { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime" };

export type Kind = "photo" | "video";

/** What an upload is, from its name and declared type; null for anything we don't take. */
export function uploadKind(name: string, type: string): { kind: Kind; mime: string; ext: string } | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (type === "image/jpeg" || ["jpg", "jpeg"].includes(ext)) return { kind: "photo", mime: "image/jpeg", ext: "jpg" };
  const mime = VIDEO_TYPES[ext];
  if (mime && (!type || type === mime || type.startsWith("video/"))) return { kind: "video", mime, ext };
  return null;
}

export function sizeError(kind: Kind, bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes <= 0) return "That file is empty.";
  if (kind === "photo" && bytes > MAX_PHOTO_BYTES) return "That photo is too big.";
  if (kind === "video" && bytes > MAX_VIDEO_BYTES) return "Videos can be up to 50 MB. Trim it or record a shorter clip.";
  return null;
}

/** Where an item lives: in the school's folder, then the album's. */
export const itemPrefix = (schoolId: string, albumId: string) => `${schoolId}/${albumId}/`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The item id from an uploaded path, or null when the path isn't one we handed out for this album. */
export function itemIdFromPath(path: string, schoolId: string, albumId: string): string | null {
  const prefix = itemPrefix(schoolId, albumId);
  if (!path.startsWith(prefix) || path.includes("..")) return null;
  const m = /^([0-9a-f-]{36})\.(jpg|mp4|webm|mov)$/i.exec(path.slice(prefix.length));
  return m && UUID.test(m[1]!) ? m[1]!.toLowerCase() : null;
}

export function expiresAt(publishedAt: Date, months: number): Date {
  const d = new Date(publishedAt);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

// ------------------------------------------------------------------ who sees what

export type FamilyKid = { student_id: string; school_id: string; class_id: string | null };
export type AlbumScope = { school_id: string; audience: Audience; class_id: string | null };

/** Whether a family sees an item of this album: their child is at the school, in the class, or tagged in it. */
export function familySees(album: AlbumScope, itemTags: readonly string[], kids: readonly FamilyKid[]): boolean {
  const here = kids.filter((k) => k.school_id === album.school_id);
  if (!here.length) return false;
  if (album.audience === "school") return true;
  if (album.audience === "class") return !!album.class_id && here.some((k) => k.class_id === album.class_id);
  return here.some((k) => itemTags.includes(k.student_id));
}

/** "Inter-house Sports 2026 · 3.jpg": a safe file name for a download. */
export function downloadName(title: string, n: number, ext: string): string {
  const base = title.replace(/[^\w\s-]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) || "School photo";
  return `${base} ${n}.${ext}`;
}
