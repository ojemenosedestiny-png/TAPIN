/**
 * The school website: what a school writes for its own public site at its TapIn address, and the checks on it.
 * Plain module (no server code): used by the dashboard editor, the public page and tests.
 */
import { z } from "zod";
import { normaliseNgPhone } from "@/lib/phone";

export const WEBSITE_BUCKET = "website";
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MAX_GALLERY = 12;
export const MAX_POSTS = 200;

export const SECTIONS = ["highlights", "about", "programmes", "news", "gallery", "contact"] as const;
export type Section = (typeof SECTIONS)[number];
export const SECTION_LABEL: Record<Section, string> = {
  highlights: "Highlights", about: "About", programmes: "Programmes", news: "Notices and events", gallery: "Gallery", contact: "Contact",
};
/** The words in the site's top bar for each section. */
export const NAV_LABEL: Record<Section, string> = {
  highlights: "Why us", about: "About", programmes: "Programmes", news: "News", gallery: "Gallery", contact: "Contact",
};

export const ICONS = ["book", "shield", "users", "trophy", "heart", "star", "palette", "globe", "flask", "music", "bus", "laptop"] as const;
export type IconKey = (typeof ICONS)[number];
export const ICON_LABEL: Record<IconKey, string> = {
  book: "Book", shield: "Shield", users: "People", trophy: "Trophy", heart: "Heart", star: "Star", palette: "Art",
  globe: "Globe", flask: "Science", music: "Music", bus: "Bus", laptop: "Computer",
};

export type Highlight = { title: string; text: string; icon: IconKey };
export type Figure = { value: string; label: string };
export type Programme = { name: string; ages: string; text: string };
export type GalleryPhoto = { path: string; caption: string };

export type WebsiteContent = {
  published: boolean; publishedAt: string | null;
  heroTitle: string | null; heroText: string | null; heroPhoto: string | null; videoUrl: string | null;
  highlights: Highlight[]; aboutTitle: string | null; aboutText: string | null; aboutPhoto: string | null;
  figures: Figure[]; programmes: Programme[]; gallery: GalleryPhoto[];
  address: string | null; phone: string | null; email: string | null; hours: string | null; mapUrl: string | null;
  sections: Section[];
};

export const EMPTY_CONTENT: WebsiteContent = {
  published: false, publishedAt: null, heroTitle: null, heroText: null, heroPhoto: null, videoUrl: null,
  highlights: [], aboutTitle: null, aboutText: null, aboutPhoto: null, figures: [], programmes: [], gallery: [],
  address: null, phone: null, email: null, hours: null, mapUrl: null, sections: [...SECTIONS],
};

export type PostKind = "notice" | "event";
export type WebsitePost = {
  id: string; kind: PostKind; title: string; body: string | null; eventOn: string | null; eventTime: string | null;
  place: string | null; onWebsite: boolean; createdAt: string;
};

// ---------------------------------------------------------------------------
// Reading what the database holds (anything odd in the JSON is dropped, never shown)
// ---------------------------------------------------------------------------
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : "");
const isIcon = (v: unknown): v is IconKey => typeof v === "string" && (ICONS as readonly string[]).includes(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function readHighlights(v: unknown): Highlight[] {
  return arr(v).map(obj).map((h) => ({ title: str(h.title, 40), text: str(h.text, 160), icon: isIcon(h.icon) ? h.icon : "star" })).filter((h) => h.title).slice(0, 4);
}
export function readFigures(v: unknown): Figure[] {
  return arr(v).map(obj).map((f) => ({ value: str(f.value, 12), label: str(f.label, 40) })).filter((f) => f.value && f.label).slice(0, 4);
}
export function readProgrammes(v: unknown): Programme[] {
  return arr(v).map(obj).map((p) => ({ name: str(p.name, 60), ages: str(p.ages, 40), text: str(p.text, 300) })).filter((p) => p.name).slice(0, 6);
}
export function readGallery(v: unknown): GalleryPhoto[] {
  return arr(v).map(obj).map((g) => ({ path: typeof g.path === "string" ? g.path : "", caption: str(g.caption, 120) })).filter((g) => g.path).slice(0, MAX_GALLERY);
}
export function readSections(v: unknown): Section[] {
  return arr(v).filter((s): s is Section => typeof s === "string" && (SECTIONS as readonly string[]).includes(s));
}

// ---------------------------------------------------------------------------
// The editor's form
// ---------------------------------------------------------------------------
const opt = (max: number, what: string) =>
  z.string().trim().max(max, `${what} is too long (${max} characters at most).`).transform((v) => v || null);
const https = (what: string) =>
  z.string().trim().max(500, `${what} is too long.`)
    .refine((v) => !v || /^https:\/\/\S+$/.test(v), `${what} must start with https://`)
    .transform((v) => v || null);

export const contentSchema = z.object({
  hero_title: opt(80, "The headline"),
  hero_text: opt(300, "The text under the headline"),
  video_url: https("The video link"),
  highlights: z.array(z.object({ title: z.string().trim().max(40, "A highlight's title is too long (40 at most)."), text: z.string().trim().max(160, "A highlight's text is too long (160 at most)."), icon: z.enum(ICONS).catch("star") })).max(4)
    .transform((a) => a.filter((h) => h.title)),
  about_title: opt(80, "The About title"),
  about_text: opt(2000, "The About text"),
  figures: z.array(z.object({ value: z.string().trim().max(12, "A figure is too long (12 at most)."), label: z.string().trim().max(40, "A figure's label is too long (40 at most).") })).max(4)
    .transform((a) => a.filter((f) => f.value || f.label))
    .refine((a) => a.every((f) => f.value && f.label), "Give each figure both a number and what it counts."),
  programmes: z.array(z.object({ name: z.string().trim().max(60, "A programme name is too long (60 at most)."), ages: z.string().trim().max(40, "An age range is too long (40 at most)."), text: z.string().trim().max(300, "A programme's text is too long (300 at most).") })).max(6)
    .transform((a) => a.filter((p) => p.name || p.ages || p.text))
    .refine((a) => a.every((p) => p.name), "Give each programme a name."),
  address: opt(300, "The address"),
  phone: z.string().trim().max(20).refine((v) => !v || normaliseNgPhone(v) !== null, "Enter a Nigerian phone number, like 0803 123 4567.")
    .transform((v) => (v ? normaliseNgPhone(v) : null)),
  email: z.string().trim().toLowerCase().max(254).refine((v) => !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "Enter a valid email address.")
    .transform((v) => v || null),
  hours: opt(120, "The opening hours"),
  map_url: https("The map link"),
  sections: z.array(z.enum(SECTIONS)).max(SECTIONS.length),
});
export type ContentInput = z.infer<typeof contentSchema>;

export const postSchema = z.object({
  kind: z.enum(["notice", "event"]),
  title: z.string().trim().min(1, "Give it a title.").max(120, "The title is too long (120 at most)."),
  body: opt(1500, "The text"),
  event_on: z.string().trim().refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), "Choose a date.").transform((v) => v || null),
  event_time: z.string().trim().refine((v) => !v || /^([01]\d|2[0-3]):[0-5]\d$/.test(v), "Choose a time.").transform((v) => v || null),
  place: opt(120, "The place"),
  on_website: z.boolean(),
}).superRefine((p, ctx) => {
  if (p.kind === "event" && !p.event_on) ctx.addIssue({ code: "custom", path: ["event_on"], message: "Choose the event's date." });
}).transform((p) => (p.kind === "notice" ? { ...p, event_on: null, event_time: null, place: null } : p));
export type PostInput = z.infer<typeof postSchema>;

/** What still stops the site being published (an empty list: ready). */
export function missingForPublish(c: WebsiteContent): string[] {
  const out: string[] = [];
  if (!c.heroTitle) out.push("a headline for the front of the site");
  return out;
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------
export function photoExt(type: string): "jpg" | "png" | "webp" | null {
  return type === "image/jpeg" ? "jpg" : type === "image/png" ? "png" : type === "image/webp" ? "webp" : null;
}
/** The first bytes really are the picture type the browser said. */
export function photoLooksRight(type: string, head: Uint8Array): boolean {
  const b = (i: number) => head[i];
  if (type === "image/jpeg") return b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff;
  if (type === "image/png") return b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47;
  if (type === "image/webp") return String.fromCharCode(...head.subarray(0, 4)) === "RIFF" && String.fromCharCode(...head.subarray(8, 12)) === "WEBP";
  return false;
}
const FILE = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;
/** A photo's file name from its stored path, only if it sits in this school's folder. */
export function photoFile(schoolId: string, path: string | null | undefined): string | null {
  if (!path?.startsWith(`${schoolId}/`)) return null;
  const file = path.slice(schoolId.length + 1);
  return FILE.test(file) ? file : null;
}
export const isPhotoFile = (v: unknown): v is string => typeof v === "string" && FILE.test(v);
/** Every photo the site may show (the hero, the About photo and the gallery). */
export function sitePhotos(c: Pick<WebsiteContent, "heroPhoto" | "aboutPhoto" | "gallery">): string[] {
  return [c.heroPhoto, c.aboutPhoto, ...c.gallery.map((g) => g.path)].filter((p): p is string => !!p);
}

// ---------------------------------------------------------------------------
// What the public page shows
// ---------------------------------------------------------------------------
/** Notices newest first; events from today on, soonest first. Only those marked for the website. */
export function sitePosts(posts: WebsitePost[], today: string): { notices: WebsitePost[]; events: WebsitePost[] } {
  const shown = posts.filter((p) => p.onWebsite);
  return {
    notices: shown.filter((p) => p.kind === "notice").sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 4),
    events: shown.filter((p) => p.kind === "event" && (p.eventOn ?? "") >= today)
      .sort((a, b) => `${a.eventOn}${a.eventTime ?? ""}`.localeCompare(`${b.eventOn}${b.eventTime ?? ""}`)).slice(0, 4),
  };
}

/** The sections that have something in them, in the order the page shows them. */
export function visibleSections(c: WebsiteContent, news: { notices: unknown[]; events: unknown[] }): Section[] {
  const has: Record<Section, boolean> = {
    highlights: c.highlights.length > 0,
    about: !!(c.aboutText || c.aboutTitle),
    programmes: c.programmes.length > 0,
    news: news.notices.length + news.events.length > 0,
    gallery: c.gallery.length > 0,
    contact: !!(c.address || c.phone || c.email || c.hours || c.mapUrl),
  };
  return SECTIONS.filter((s) => c.sections.includes(s) && has[s]);
}

/** "Fri 13 Feb" and "9:00 AM", for an event. */
export function eventWhen(date: string, time: string | null): { day: string; month: string; weekday: string; time: string | null } {
  const d = new Date(`${date}T12:00:00Z`);
  const t = time ? new Date(`2000-01-01T${time}:00Z`).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }) : null;
  return {
    day: String(d.getUTCDate()),
    month: d.toLocaleDateString("en-NG", { month: "short", timeZone: "UTC" }),
    weekday: d.toLocaleDateString("en-NG", { weekday: "long", timeZone: "UTC" }),
    time: t,
  };
}
