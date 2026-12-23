/**
 * The school website, server side. Every write is the Director's or a school admin's, after the role and module
 * checks in the dashboard's actions; the public page reads through publicSite, which shows nothing unless the module
 * is on, the school isn't suspended, and the site is published.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { isSuspended } from "@/lib/suspension";
import { localDate } from "@/lib/time";
import {
  EMPTY_CONTENT, MAX_GALLERY, MAX_PHOTO_BYTES, MAX_POSTS, WEBSITE_BUCKET, missingForPublish, photoExt, photoFile, photoLooksRight,
  readFigures, readGallery, readHighlights, readProgrammes, readSections, sitePhotos, sitePosts,
  type ContentInput, type PostInput, type WebsiteContent, type WebsitePost,
} from "@/lib/website";

type Db = SupabaseClient;
type Result = { ok: true } | { ok: false; error: string };

const COLUMNS = "published, published_at, hero_title, hero_text, hero_photo, video_url, highlights, about_title, about_text, about_photo, figures, programmes, gallery, address, phone, email, hours, map_url, sections";

export async function loadContent(db: Db, schoolId: string): Promise<WebsiteContent> {
  const { data, error } = await db.from("website_settings").select(COLUMNS).eq("school_id", schoolId).maybeSingle();
  if (error) console.error("website content", error.code);
  if (!data) return { ...EMPTY_CONTENT, sections: [...EMPTY_CONTENT.sections] };
  return {
    published: !!data.published, publishedAt: data.published_at as string | null,
    heroTitle: data.hero_title, heroText: data.hero_text, heroPhoto: data.hero_photo, videoUrl: data.video_url,
    highlights: readHighlights(data.highlights), aboutTitle: data.about_title, aboutText: data.about_text, aboutPhoto: data.about_photo,
    figures: readFigures(data.figures), programmes: readProgrammes(data.programmes), gallery: readGallery(data.gallery),
    address: data.address, phone: data.phone, email: data.email, hours: data.hours, mapUrl: data.map_url,
    sections: readSections(data.sections),
  };
}

export async function loadPosts(db: Db, schoolId: string): Promise<WebsitePost[]> {
  const { data, error } = await db.from("website_posts").select("id, kind, title, body, event_on, event_time, place, on_website, created_at")
    .eq("school_id", schoolId).order("created_at", { ascending: false }).limit(MAX_POSTS);
  if (error) console.error("website posts", error.code);
  return (data ?? []).map((p) => ({
    id: p.id as string, kind: p.kind as "notice" | "event", title: p.title as string, body: p.body as string | null,
    eventOn: p.event_on as string | null, eventTime: p.event_time as string | null, place: p.place as string | null,
    onWebsite: !!p.on_website, createdAt: p.created_at as string,
  }));
}

/** Saves the words (photos and publishing have their own steps). */
export async function saveContent(db: Db, schoolId: string, actor: string, input: ContentInput): Promise<Result> {
  const row = {
    school_id: schoolId, updated_by: actor,
    hero_title: input.hero_title, hero_text: input.hero_text, video_url: input.video_url, highlights: input.highlights,
    about_title: input.about_title, about_text: input.about_text, figures: input.figures, programmes: input.programmes,
    address: input.address, phone: input.phone, email: input.email, hours: input.hours, map_url: input.map_url, sections: input.sections,
  };
  const now = await loadContent(db, schoolId);
  if (now.published && !input.hero_title) return { ok: false, error: "A published website needs a headline. Take it offline first, or keep a headline." };
  const { error } = await db.from("website_settings").upsert(row, { onConflict: "school_id" });
  if (error) { console.error("website save", error.code); return { ok: false, error: "Couldn't save. Check the words and try again." }; }
  return { ok: true };
}

export async function setPublished(db: Db, schoolId: string, actor: string, on: boolean): Promise<Result> {
  const c = await loadContent(db, schoolId);
  if (on) {
    const missing = missingForPublish(c);
    if (missing.length) return { ok: false, error: `Before publishing, add ${missing.join(" and ")}.` };
  }
  // An update, not an upsert: Postgres checks a would-be new row (with no headline) before it sees the row exists.
  const { data, error } = await db.from("website_settings")
    .update({ updated_by: actor, published: on, published_at: on ? new Date().toISOString() : null }).eq("school_id", schoolId).select("school_id");
  if (error) { console.error("website publish", error.code); return { ok: false, error: "Couldn't change that. Try again." }; }
  if (on && !data?.length) return { ok: false, error: "Save your website's words first." };
  return { ok: true };
}

export type PhotoSlot = "hero" | "about" | "gallery";

/** Stores a photo the school chose for its website, in its own folder of the website bucket. */
export async function addPhoto(db: Db, schoolId: string, actor: string, slot: PhotoSlot, file: File, caption: string): Promise<Result> {
  const ext = photoExt(file.type);
  if (!ext) return { ok: false, error: "Choose a photo (JPG, PNG or WebP)." };
  if (file.size === 0) return { ok: false, error: "That photo is empty." };
  if (file.size > MAX_PHOTO_BYTES) return { ok: false, error: "That photo is over 4 MB. Choose a smaller one." };
  const c = await loadContent(db, schoolId);
  if (slot === "gallery" && c.gallery.length >= MAX_GALLERY) return { ok: false, error: `The gallery holds ${MAX_GALLERY} photos. Remove one first.` };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!photoLooksRight(file.type, bytes.subarray(0, 12))) return { ok: false, error: "That file doesn't look like a photo." };
  const path = `${schoolId}/${randomUUID()}.${ext}`;
  const up = await db.storage.from(WEBSITE_BUCKET).upload(path, bytes, { contentType: file.type, upsert: false });
  if (up.error) { console.error("website photo upload", up.error.message); return { ok: false, error: "Couldn't upload the photo. Try again." }; }
  const old = slot === "hero" ? c.heroPhoto : slot === "about" ? c.aboutPhoto : null;
  const change = slot === "hero" ? { hero_photo: path } : slot === "about" ? { about_photo: path }
    : { gallery: [...c.gallery, { path, caption: caption.trim().slice(0, 120) }] };
  const { error } = await db.from("website_settings").upsert({ school_id: schoolId, updated_by: actor, ...change }, { onConflict: "school_id" });
  if (error) {
    await db.storage.from(WEBSITE_BUCKET).remove([path]);
    console.error("website photo save", error.code);
    return { ok: false, error: "Couldn't save the photo. Try again." };
  }
  if (old && photoFile(schoolId, old)) await db.storage.from(WEBSITE_BUCKET).remove([old]);
  return { ok: true };
}

/** Takes a photo off the site and deletes the file. */
export async function removePhoto(db: Db, schoolId: string, actor: string, slot: PhotoSlot, file: string): Promise<Result> {
  const c = await loadContent(db, schoolId);
  const path = `${schoolId}/${file}`;
  let change: Record<string, unknown>;
  if (slot === "hero" && c.heroPhoto === path) change = { hero_photo: null };
  else if (slot === "about" && c.aboutPhoto === path) change = { about_photo: null };
  else if (slot === "gallery" && c.gallery.some((g) => g.path === path)) change = { gallery: c.gallery.filter((g) => g.path !== path) };
  else return { ok: false, error: "That photo wasn't found." };
  const { error } = await db.from("website_settings").update({ ...change, updated_by: actor }).eq("school_id", schoolId);
  if (error) { console.error("website photo remove", error.code); return { ok: false, error: "Couldn't remove the photo. Try again." }; }
  await db.storage.from(WEBSITE_BUCKET).remove([path]);
  return { ok: true };
}

export async function addPost(db: Db, schoolId: string, actor: string, p: PostInput): Promise<Result & { id?: string }> {
  const { count } = await db.from("website_posts").select("id", { count: "exact", head: true }).eq("school_id", schoolId);
  if ((count ?? 0) >= MAX_POSTS) return { ok: false, error: `You have ${MAX_POSTS} notices and events. Remove some old ones first.` };
  const { data, error } = await db.from("website_posts").insert({
    school_id: schoolId, created_by: actor, kind: p.kind, title: p.title, body: p.body,
    event_on: p.event_on, event_time: p.event_time, place: p.place, on_website: p.on_website,
  }).select("id").single();
  if (error) { console.error("website post add", error.code); return { ok: false, error: "Couldn't save it. Try again." }; }
  return { ok: true, id: data.id as string };
}

export async function updatePost(db: Db, schoolId: string, id: string, p: PostInput): Promise<Result> {
  const { data, error } = await db.from("website_posts").update({
    kind: p.kind, title: p.title, body: p.body, event_on: p.event_on, event_time: p.event_time, place: p.place, on_website: p.on_website,
  }).eq("id", id).eq("school_id", schoolId).select("id");
  if (error) { console.error("website post edit", error.code); return { ok: false, error: "Couldn't save it. Try again." }; }
  return data?.length ? { ok: true } : { ok: false, error: "That notice or event wasn't found." };
}

export async function setPostShown(db: Db, schoolId: string, id: string, on: boolean): Promise<Result> {
  const { data, error } = await db.from("website_posts").update({ on_website: on }).eq("id", id).eq("school_id", schoolId).select("id");
  if (error) { console.error("website post show", error.code); return { ok: false, error: "Couldn't change that. Try again." }; }
  return data?.length ? { ok: true } : { ok: false, error: "That notice or event wasn't found." };
}

export async function removePost(db: Db, schoolId: string, id: string): Promise<Result> {
  const { data, error } = await db.from("website_posts").delete().eq("id", id).eq("school_id", schoolId).select("id");
  if (error) { console.error("website post remove", error.code); return { ok: false, error: "Couldn't remove it. Try again." }; }
  return data?.length ? { ok: true } : { ok: false, error: "That notice or event wasn't found." };
}

/** Is the school's website live right now (module on, not suspended, published)? */
export async function siteIsLive(db: Db, schoolId: string, content?: WebsiteContent): Promise<boolean> {
  if (!(await schoolHas(db, schoolId, "website"))) return false;
  const c = content ?? (await loadContent(db, schoolId));
  if (!c.published) return false;
  return !(await isSuspended(db, schoolId));
}

export type SiteData = { content: WebsiteContent; news: ReturnType<typeof sitePosts> };

/** What the public page shows, or null: then the address keeps showing the sign-in page. */
export async function publicSite(db: Db, schoolId: string): Promise<SiteData | null> {
  if (!(await schoolHas(db, schoolId, "website"))) return null;
  const content = await loadContent(db, schoolId);
  if (!(await siteIsLive(db, schoolId, content))) return null;
  return { content, news: await siteNews(db, schoolId) };
}

/** The preview in the dashboard: the same page, published or not. */
export async function previewSite(db: Db, schoolId: string): Promise<SiteData> {
  return { content: await loadContent(db, schoolId), news: await siteNews(db, schoolId) };
}

async function siteNews(db: Db, schoolId: string) {
  const { data: school } = await db.from("schools").select("timezone").eq("id", schoolId).single();
  return sitePosts(await loadPosts(db, schoolId), localDate(new Date(), (school?.timezone as string | undefined) ?? "Africa/Lagos"));
}

/**
 * The photo file for app/api/site-photo, or null. Only a photo the school chose for its site, and only while the site
 * is live, unless `preview` (the school's own Director or admin looking at the preview).
 */
export async function sitePhoto(db: Db, schoolId: string, file: string, preview: boolean): Promise<{ bytes: Blob; type: string } | null> {
  const content = await loadContent(db, schoolId);
  const path = `${schoolId}/${file}`;
  if (!sitePhotos(content).includes(path)) return null;
  if (!preview && !(await siteIsLive(db, schoolId, content))) return null;
  if (preview && !(await schoolHas(db, schoolId, "website"))) return null;
  const { data } = await db.storage.from(WEBSITE_BUCKET).download(path);
  if (!data) return null;
  const type = file.endsWith(".png") ? "image/png" : file.endsWith(".webp") ? "image/webp" : "image/jpeg";
  return { bytes: data, type };
}
