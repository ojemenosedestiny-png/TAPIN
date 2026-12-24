import { isAdminRole } from "@/lib/auth/roles";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { watermarkText } from "@/lib/moments";
import { watermark } from "@/lib/moments-server";
import { signItem } from "@/lib/gallery-link";
import {
  DEFAULT_KEEP_MONTHS, GALLERY_BUCKET, KEEP_MONTHS, MAX_ITEMS, PHOTO_SIDE, THUMB_SIDE,
  downloadName, expiresAt, familySees, itemIdFromPath, itemPrefix, sizeError, uploadKind,
  type Audience, type FamilyKid, type KeepMonths, type Kind, type Variant,
} from "@/lib/gallery";

type Db = SupabaseClient;
export type Staff = { id: string; schoolId: string; role: string };
type Fail = { ok: false; error: string };

// ------------------------------------------------------------------ settings and the media team

export async function galleryOn(db: Db, schoolId: string | null): Promise<boolean> {
  return !!schoolId && schoolHas(db, schoolId, "gallery");
}

export async function keepMonths(db: Db, schoolId: string): Promise<KeepMonths> {
  const { data } = await db.from("gallery_settings").select("keep_months").eq("school_id", schoolId).maybeSingle();
  const m = Number(data?.keep_months);
  return (KEEP_MONTHS as readonly number[]).includes(m) ? (m as KeepMonths) : DEFAULT_KEEP_MONTHS;
}

/** Directors and school admins always; other staff when they're on the media team. */
export async function isGalleryEditor(db: Db, user: Staff): Promise<boolean> {
  if (isAdminRole(user.role)) return true;
  const { data } = await db.from("gallery_team").select("user_id").eq("school_id", user.schoolId).eq("user_id", user.id).maybeSingle();
  return !!data;
}

export async function galleryTeam(db: Db, schoolId: string): Promise<string[]> {
  const { data } = await db.from("gallery_team").select("user_id").eq("school_id", schoolId);
  return (data ?? []).map((r) => r.user_id as string);
}

/** Staff who could be on the media team (not directors or admins: they always are). */
export async function teamCandidates(db: Db, schoolId: string): Promise<{ id: string; name: string; role: string }[]> {
  const { data } = await db.from("users").select("id, name, role").eq("school_id", schoolId).not("role", "in", "(super_admin,director,school_admin)").order("name");
  return (data ?? []).map((u) => ({ id: u.id as string, name: (u.name as string) || "Staff member", role: u.role as string }));
}

export async function saveGallerySettings(db: Db, schoolId: string, actorId: string, o: { keepMonths: KeepMonths; team: string[] }): Promise<{ ok: true } | Fail> {
  const allowed = new Set((await teamCandidates(db, schoolId)).map((c) => c.id));
  const team = [...new Set(o.team)];
  if (team.some((id) => !allowed.has(id))) return { ok: false, error: "Choose staff from your school." };
  const { error } = await db.from("gallery_settings").upsert({ school_id: schoolId, keep_months: o.keepMonths, updated_by: actorId, updated_at: new Date().toISOString() });
  if (error) return { ok: false, error: "Couldn't save. Please try again." };
  const now = await galleryTeam(db, schoolId);
  const gone = now.filter((id) => !team.includes(id));
  const added = team.filter((id) => !now.includes(id));
  if (gone.length) await db.from("gallery_team").delete().eq("school_id", schoolId).in("user_id", gone);
  if (added.length) {
    const { error: e2 } = await db.from("gallery_team").insert(added.map((user_id) => ({ school_id: schoolId, user_id, added_by: actorId })));
    if (e2) return { ok: false, error: "Couldn't save the media team. Please try again." };
  }
  return { ok: true };
}

// ------------------------------------------------------------------ albums

export type AlbumInput = { title: string; note: string | null; eventDate: string; audience: Audience; classId: string | null; allowDownload: boolean };
export type Album = {
  id: string; school_id: string; title: string; note: string | null; event_date: string; audience: Audience; class_id: string | null;
  allow_download: boolean; status: "draft" | "published"; cover_item_id: string | null; published_at: string | null; expires_at: string | null;
  consent_confirmed_at: string | null; created_by: string | null;
};
const ALBUM_COLS = "id, school_id, title, note, event_date, audience, class_id, allow_download, status, cover_item_id, published_at, expires_at, consent_confirmed_at, created_by";

async function classOk(db: Db, schoolId: string, o: AlbumInput): Promise<string | null> {
  if (o.audience !== "class") return null;
  if (!o.classId) return "Choose the class.";
  const { data } = await db.from("classes").select("id").eq("id", o.classId).eq("school_id", schoolId).maybeSingle();
  return data ? null : "Choose one of your school's classes.";
}

export async function createAlbum(db: Db, user: Staff, o: AlbumInput): Promise<{ ok: true; id: string } | Fail> {
  if (!(await isGalleryEditor(db, user))) return { ok: false, error: "Only the media team can make albums." };
  const bad = await classOk(db, user.schoolId, o);
  if (bad) return { ok: false, error: bad };
  const { data, error } = await db.from("gallery_albums").insert({
    school_id: user.schoolId, title: o.title, note: o.note, event_date: o.eventDate, audience: o.audience,
    class_id: o.audience === "class" ? o.classId : null, allow_download: o.allowDownload, created_by: user.id,
  }).select("id").single();
  if (error || !data) { console.error("gallery album insert", error?.code); return { ok: false, error: "Couldn't make the album. Please try again." }; }
  return { ok: true, id: data.id as string };
}

/** An album this login may change: one of their school's, when they're on the media team. */
export async function editableAlbum(db: Db, user: Staff, id: string): Promise<Album | null> {
  if (!(await isGalleryEditor(db, user))) return null;
  const { data } = await db.from("gallery_albums").select(ALBUM_COLS).eq("id", id).eq("school_id", user.schoolId).maybeSingle();
  return (data as Album | null) ?? null;
}

/** Changes the details. Who it's shared with can only change while it's a draft. */
export async function updateAlbum(db: Db, user: Staff, id: string, o: AlbumInput): Promise<{ ok: true } | Fail> {
  const a = await editableAlbum(db, user, id);
  if (!a) return { ok: false, error: "Couldn't find that album." };
  const classId = o.audience === "class" ? o.classId : null;
  if (a.status === "published" && (a.audience !== o.audience || a.class_id !== classId)) return { ok: false, error: "Unpublish the album first to change who sees it." };
  const bad = await classOk(db, user.schoolId, o);
  if (bad) return { ok: false, error: bad };
  const { error } = await db.from("gallery_albums").update({
    title: o.title, note: o.note, event_date: o.eventDate, audience: o.audience, class_id: classId, allow_download: o.allowDownload,
  }).eq("id", a.id);
  return error ? { ok: false, error: "Couldn't save. Please try again." } : { ok: true };
}

/** Children whose parents said no to photos (named, for the person publishing), and how many haven't answered. */
export async function noPhotoChildren(db: Db, schoolId: string, classId: string | null): Promise<{ saidNo: { id: string; name: string; className: string | null }[]; notAnswered: number }> {
  let q = db.from("students").select("id, first_name, last_name, classes(name)").eq("school_id", schoolId).eq("status", "active");
  if (classId) q = q.eq("class_id", classId);
  const { data: kids } = await q.order("first_name").limit(5000);
  const ids = (kids ?? []).map((k) => k.id as string);
  const answers = new Map<string, Set<string>>();
  for (let i = 0; i < ids.length; i += 500) {
    const { data } = await db.from("media_consents").select("student_id, answer").in("student_id", ids.slice(i, i + 500));
    for (const c of data ?? []) answers.set(c.student_id as string, (answers.get(c.student_id as string) ?? new Set()).add(c.answer as string));
  }
  const saidNo = (kids ?? []).filter((k) => answers.get(k.id as string)?.has("no")).map((k) => ({
    id: k.id as string, name: `${k.first_name} ${k.last_name}`, className: (k.classes as unknown as { name: string } | null)?.name ?? null,
  }));
  return { saidNo, notAnswered: ids.filter((id) => !answers.has(id)).length };
}

export async function publishAlbum(db: Db, user: Staff, id: string, confirmed: boolean, now = new Date()): Promise<{ ok: true } | Fail> {
  const a = await editableAlbum(db, user, id);
  if (!a) return { ok: false, error: "Couldn't find that album." };
  if (a.status === "published") return { ok: true };
  const { data: items } = await db.from("gallery_items").select("id, gallery_tags(student_id)").eq("album_id", a.id).is("hidden_at", null);
  if (!(items ?? []).length) return { ok: false, error: "Add at least one photo or video first." };
  if (a.audience === "class" && !a.class_id) return { ok: false, error: "Choose the class first." };
  if (a.audience === "tagged") {
    if (!(items ?? []).some((i) => ((i.gallery_tags as unknown as unknown[]) ?? []).length)) return { ok: false, error: "Tag at least one child, so their parents can see it." };
  } else if (!confirmed) {
    return { ok: false, error: "Please confirm none of the children whose parents said no appear." };
  }
  const months = await keepMonths(db, user.schoolId);
  const patch: Record<string, unknown> = {
    status: "published", published_at: now.toISOString(), expires_at: expiresAt(now, months).toISOString(),
    cover_item_id: a.cover_item_id ?? (items ?? [])[0]!.id,
  };
  if (a.audience !== "tagged") Object.assign(patch, { consent_confirmed_by: user.id, consent_confirmed_at: now.toISOString() });
  const { error } = await db.from("gallery_albums").update(patch).eq("id", a.id);
  if (error) { console.error("gallery publish", error.code); return { ok: false, error: "Couldn't publish. Please try again." }; }
  return { ok: true };
}

export async function unpublishAlbum(db: Db, user: Staff, id: string): Promise<{ ok: true } | Fail> {
  const a = await editableAlbum(db, user, id);
  if (!a) return { ok: false, error: "Couldn't find that album." };
  const { error } = await db.from("gallery_albums").update({ status: "draft", published_at: null, expires_at: null, consent_confirmed_by: null, consent_confirmed_at: null }).eq("id", a.id);
  return error ? { ok: false, error: "Couldn't unpublish. Please try again." } : { ok: true };
}

/** Deletes an album entirely: its files and rows. */
export async function deleteAlbum(db: Db, schoolId: string, id: string): Promise<boolean> {
  const { data: items } = await db.from("gallery_items").select("path, thumb_path").eq("album_id", id).eq("school_id", schoolId);
  const paths = (items ?? []).flatMap((i) => [i.path as string, i.thumb_path as string | null]).filter((p): p is string => !!p);
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await db.storage.from(GALLERY_BUCKET).remove(paths.slice(i, i + 100));
    if (error) return false;
  }
  const { error } = await db.from("gallery_albums").delete().eq("id", id).eq("school_id", schoolId);
  return !error;
}

// ------------------------------------------------------------------ items

/** Step 1 of an upload: a one-time link the browser sends the file to, inside the album's folder. */
export async function startItem(db: Db, user: Staff, albumId: string, name: string, type: string, size: number): Promise<{ ok: true; path: string; token: string; kind: Kind } | Fail> {
  const a = await editableAlbum(db, user, albumId);
  if (!a) return { ok: false, error: "Couldn't find that album." };
  const k = uploadKind(name, type);
  if (!k) return { ok: false, error: "Add photos (JPG) or videos (MP4, WebM or MOV)." };
  const tooBig = sizeError(k.kind, size);
  if (tooBig) return { ok: false, error: tooBig };
  const { count } = await db.from("gallery_items").select("id", { count: "exact", head: true }).eq("album_id", a.id);
  if ((count ?? 0) >= MAX_ITEMS) return { ok: false, error: `An album holds up to ${MAX_ITEMS} photos and videos. Start another album.` };
  const { data, error } = await db.storage.from(GALLERY_BUCKET).createSignedUploadUrl(`${itemPrefix(user.schoolId, a.id)}${randomUUID()}.${k.ext}`);
  if (error || !data) return { ok: false, error: "Could not start the upload. Please try again." };
  return { ok: true, path: data.path, token: data.token, kind: k.kind };
}

async function photoAndThumb(input: Buffer) {
  const full = await sharp(input, { failOn: "error" }).rotate()
    .resize({ width: PHOTO_SIDE, height: PHOTO_SIDE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 84, mozjpeg: true }).toBuffer({ resolveWithObject: true }); // location and camera data are dropped
  const thumb = await sharp(full.data).resize({ width: THUMB_SIDE, height: THUMB_SIDE, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78, mozjpeg: true }).toBuffer();
  return { full: full.data, width: full.info.width, height: full.info.height, thumb };
}

/**
 * Step 2: the file arrived. A photo is made upright, cleaned of location data and given a thumbnail; a video gets
 * the still the phone made from it (optional). Anything that doesn't check out is removed.
 */
export async function finishItem(db: Db, user: Staff, albumId: string, path: string, poster: Buffer | null): Promise<{ ok: true; id: string } | Fail> {
  const a = await editableAlbum(db, user, albumId);
  if (!a) return { ok: false, error: "Couldn't find that album." };
  const id = itemIdFromPath(path, user.schoolId, a.id);
  if (!id) return { ok: false, error: "That upload doesn't belong to this album." };
  const bucket = db.storage.from(GALLERY_BUCKET);
  const drop = async (extra: string[] = []) => { await bucket.remove([path, ...extra]); };
  const k = uploadKind(path, "");
  if (!k) { await drop(); return { ok: false, error: "That kind of file can't be added." }; }
  const { data: sort } = await db.from("gallery_items").select("sort").eq("album_id", a.id).order("sort", { ascending: false }).limit(1).maybeSingle();
  const row: Record<string, unknown> = { id, album_id: a.id, school_id: user.schoolId, kind: k.kind, path, mime: k.mime, sort: ((sort?.sort as number | undefined) ?? -1) + 1, created_by: user.id };

  if (k.kind === "photo") {
    const { data: file, error } = await bucket.download(path);
    if (error || !file) return { ok: false, error: "The photo didn't arrive. Please try again." };
    let img: Awaited<ReturnType<typeof photoAndThumb>>;
    try { img = await photoAndThumb(Buffer.from(await file.arrayBuffer())); } catch { await drop(); return { ok: false, error: "That file isn't a photo we can read." }; }
    if (img.width < 100 || img.height < 100) { await drop(); return { ok: false, error: "That photo is too small." }; }
    const thumbPath = path.replace(/\.jpg$/, ".thumb.jpg");
    const up1 = await bucket.upload(path, img.full, { contentType: "image/jpeg", upsert: true });
    const up2 = await bucket.upload(thumbPath, img.thumb, { contentType: "image/jpeg", upsert: true });
    if (up1.error || up2.error) { await drop([thumbPath]); return { ok: false, error: "Couldn't save the photo. Please try again." }; }
    Object.assign(row, { bytes: img.full.length, width: img.width, height: img.height, thumb_path: thumbPath });
  } else {
    const { data: info, error } = await bucket.info(path);
    if (error || !info?.size) return { ok: false, error: "The video didn't arrive. Please try again." };
    if (sizeError("video", info.size)) { await drop(); return { ok: false, error: "Videos can be up to 50 MB." }; }
    Object.assign(row, { bytes: info.size });
    if (poster) {
      try {
        const p = await sharp(poster, { failOn: "error" }).resize({ width: THUMB_SIDE, height: THUMB_SIDE, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer({ resolveWithObject: true });
        const thumbPath = path.replace(/\.\w+$/, ".thumb.jpg");
        if (!(await bucket.upload(thumbPath, p.data, { contentType: "image/jpeg", upsert: true })).error) Object.assign(row, { thumb_path: thumbPath, width: p.info.width, height: p.info.height });
      } catch { /* no still: the video shows a plain tile */ }
    }
  }
  const { error } = await db.from("gallery_items").insert(row);
  if (error) {
    console.error("gallery item insert", error.code);
    await drop(row.thumb_path ? [row.thumb_path as string] : []);
    return { ok: false, error: "Couldn't add it to the album. Please try again." };
  }
  if (!a.cover_item_id && k.kind === "photo") await db.from("gallery_albums").update({ cover_item_id: id }).eq("id", a.id);
  return { ok: true, id };
}

async function editableItem(db: Db, user: Staff, itemId: string) {
  const { data: item } = await db.from("gallery_items").select("id, album_id, path, thumb_path, kind").eq("id", itemId).eq("school_id", user.schoolId).maybeSingle();
  if (!item) return null;
  const album = await editableAlbum(db, user, item.album_id as string);
  return album ? { item, album } : null;
}

export async function deleteItem(db: Db, user: Staff, itemId: string): Promise<{ ok: true } | Fail> {
  const x = await editableItem(db, user, itemId);
  if (!x) return { ok: false, error: "Couldn't find that photo." };
  const paths = [x.item.path as string, x.item.thumb_path as string | null].filter((p): p is string => !!p);
  const { error: se } = await db.storage.from(GALLERY_BUCKET).remove(paths);
  if (se) return { ok: false, error: "Couldn't delete it. Please try again." };
  const { error } = await db.from("gallery_items").delete().eq("id", itemId);
  return error ? { ok: false, error: "Couldn't delete it. Please try again." } : { ok: true };
}

export async function setCover(db: Db, user: Staff, itemId: string): Promise<{ ok: true } | Fail> {
  const x = await editableItem(db, user, itemId);
  if (!x || !x.item.thumb_path) return { ok: false, error: "Choose a photo for the cover." };
  const { error } = await db.from("gallery_albums").update({ cover_item_id: itemId }).eq("id", x.album.id);
  return error ? { ok: false, error: "Couldn't change the cover." } : { ok: true };
}

export async function setCaption(db: Db, user: Staff, itemId: string, caption: string | null): Promise<{ ok: true } | Fail> {
  const x = await editableItem(db, user, itemId);
  if (!x) return { ok: false, error: "Couldn't find that photo." };
  const { error } = await db.from("gallery_items").update({ caption }).eq("id", itemId);
  return error ? { ok: false, error: "Couldn't save the caption." } : { ok: true };
}

/** Children at the school who may be tagged (a yes from a parent, and no "no"), by class. */
export async function taggable(db: Db, schoolId: string, classId: string | null): Promise<{ id: string; name: string; className: string | null }[]> {
  let q = db.from("students").select("id, first_name, last_name, classes(name)").eq("school_id", schoolId).eq("status", "active");
  if (classId) q = q.eq("class_id", classId);
  const { data: kids } = await q.order("first_name").limit(5000);
  const ids = (kids ?? []).map((k) => k.id as string);
  const yes = new Set<string>(), no = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const { data } = await db.from("media_consents").select("student_id, answer").in("student_id", ids.slice(i, i + 500));
    for (const c of data ?? []) (c.answer === "yes" ? yes : no).add(c.student_id as string);
  }
  return (kids ?? []).filter((k) => yes.has(k.id as string) && !no.has(k.id as string)).map((k) => ({
    id: k.id as string, name: `${k.first_name} ${k.last_name}`, className: (k.classes as unknown as { name: string } | null)?.name ?? null,
  }));
}

/** Replaces who is tagged in one item. Only children with photo consent (the database checks too). */
export async function setTags(db: Db, user: Staff, itemId: string, studentIds: string[]): Promise<{ ok: true } | Fail> {
  const x = await editableItem(db, user, itemId);
  if (!x) return { ok: false, error: "Couldn't find that photo." };
  const want = [...new Set(studentIds)];
  const allowed = new Set((await taggable(db, user.schoolId, x.album.audience === "class" ? x.album.class_id : null)).map((k) => k.id));
  if (want.some((id) => !allowed.has(id))) return { ok: false, error: "Only children with photo consent can be tagged." };
  const { error: de } = await db.from("gallery_tags").delete().eq("item_id", itemId).not("student_id", "in", `(${want.length ? want.join(",") : "00000000-0000-0000-0000-000000000000"})`);
  if (de) return { ok: false, error: "Couldn't save the tags." };
  if (want.length) {
    const { error } = await db.from("gallery_tags").upsert(want.map((student_id) => ({ item_id: itemId, student_id, school_id: user.schoolId, tagged_by: user.id })), { onConflict: "item_id,student_id", ignoreDuplicates: true });
    if (error) return { ok: false, error: "Couldn't save the tags." };
  }
  return { ok: true };
}

/** Links for the media team's own view of an album (5 minutes, straight from storage). */
export async function staffLinks(db: Db, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return out;
  const { data } = await db.storage.from(GALLERY_BUCKET).createSignedUrls(list, 300);
  for (const r of data ?? []) if (r.path && r.signedUrl) out.set(r.path, r.signedUrl);
  return out;
}

// ------------------------------------------------------------------ parents

export type Family = { guardianIds: string[]; kids: (FamilyKid & { guardian_id: string })[] };

async function openSchools(db: Db, schoolIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const s of new Set(schoolIds)) if ((await schoolHas(db, s, "gallery")) && (await schoolHas(db, s, "parent_portal"))) out.add(s);
  return out;
}

type ItemRow = { id: string; album_id: string; kind: Kind; thumb_path: string | null; width: number | null; height: number | null; caption: string | null; sort: number; tags: string[] };

async function visibleItems(db: Db, album: Album, kids: FamilyKid[]): Promise<ItemRow[]> {
  const { data } = await db.from("gallery_items").select("id, album_id, kind, thumb_path, width, height, caption, sort, gallery_tags(student_id)")
    .eq("album_id", album.id).is("hidden_at", null).order("sort").order("created_at");
  return (data ?? []).map((i) => ({ ...(i as unknown as Omit<ItemRow, "tags">), tags: ((i.gallery_tags as unknown as { student_id: string }[]) ?? []).map((t) => t.student_id) }))
    .filter((i) => familySees(album, i.tags, kids));
}

const live = (a: Album, now: Date) => a.status === "published" && !!a.expires_at && new Date(a.expires_at) > now;
const guardianAt = (fam: Family, schoolId: string) => fam.kids.find((k) => k.school_id === schoolId)?.guardian_id ?? null;

export type FamilyAlbum = { id: string; title: string; event_date: string; audience: Audience; className: string | null; count: number; cover: string | null; schoolName: string };

/** The albums a family can open, newest event first. */
export async function familyAlbums(db: Db, fam: Family, now = new Date()): Promise<FamilyAlbum[]> {
  const schools = await openSchools(db, fam.kids.map((k) => k.school_id));
  if (!schools.size) return [];
  const { data } = await db.from("gallery_albums").select(`${ALBUM_COLS}, classes(name), schools(name)`).in("school_id", [...schools])
    .eq("status", "published").gt("expires_at", now.toISOString()).order("event_date", { ascending: false }).limit(200);
  const out: FamilyAlbum[] = [];
  for (const row of data ?? []) {
    const a = row as unknown as Album & { classes: { name: string } | null; schools: { name: string } | null };
    const pre = a.audience === "tagged" ? true : familySees(a, [], fam.kids);
    if (!pre) continue;
    const items = await visibleItems(db, a, fam.kids);
    if (!items.length) continue;
    const g = guardianAt(fam, a.school_id)!;
    const coverItem = items.find((i) => i.id === a.cover_item_id && i.thumb_path) ?? items.find((i) => i.thumb_path);
    out.push({ id: a.id, title: a.title, event_date: a.event_date, audience: a.audience, className: a.classes?.name ?? null, count: items.length,
      cover: coverItem ? signItem(coverItem.id, g, "thumb", now.getTime()) : null, schoolName: a.schools?.name ?? "" });
  }
  return out;
}

export type FamilyItem = { id: string; kind: Kind; caption: string | null; width: number | null; height: number | null; thumb: string | null; full: string; download: string | null };

/** One album for a family: only what they may see, with 5-minute links. */
export async function familyAlbum(db: Db, fam: Family, albumId: string, now = new Date()): Promise<{ album: Album & { className: string | null }; items: FamilyItem[] } | null> {
  const { data } = await db.from("gallery_albums").select(`${ALBUM_COLS}, classes(name)`).eq("id", albumId).maybeSingle();
  const a = data as unknown as (Album & { classes: { name: string } | null }) | null;
  if (!a || !live(a, now) || !(await openSchools(db, [a.school_id])).has(a.school_id)) return null;
  const items = await visibleItems(db, a, fam.kids);
  if (!items.length) return null;
  const g = guardianAt(fam, a.school_id)!;
  const t = now.getTime();
  return {
    album: { ...a, className: a.classes?.name ?? null },
    items: items.map((i) => ({
      id: i.id, kind: i.kind, caption: i.caption, width: i.width, height: i.height,
      thumb: i.thumb_path ? signItem(i.id, g, "thumb", t) : null, full: signItem(i.id, g, "full", t),
      download: a.allow_download ? signItem(i.id, g, "download", t) : null,
    })),
  };
}

/** One guardian's children, as the database links them (for the view link, which carries a guardian id). */
async function guardianKids(db: Db, guardianId: string): Promise<{ kids: FamilyKid[]; name: string } | null> {
  const [{ data: links }, { data: g }] = await Promise.all([
    db.from("student_guardians").select("students(id, school_id, class_id, status)").eq("guardian_id", guardianId),
    db.from("guardians").select("name").eq("id", guardianId).maybeSingle(),
  ]);
  if (!g) return null;
  const kids = (links ?? []).flatMap((l) => {
    const s = l.students as unknown as { id: string; school_id: string; class_id: string | null; status: string } | null;
    return s && s.status === "active" ? [{ student_id: s.id, school_id: s.school_id, class_id: s.class_id }] : [];
  });
  return { kids, name: (g.name as string) || "Parent" };
}

/** Everything the view link needs, after checking again that this guardian may see this item now. */
export async function itemForGuardian(db: Db, itemId: string, guardianId: string, now = new Date()) {
  const { data: item } = await db.from("gallery_items").select("id, album_id, school_id, kind, path, thumb_path, mime, hidden_at, sort, gallery_tags(student_id)").eq("id", itemId).maybeSingle();
  if (!item || item.hidden_at) return null;
  const [{ data: album }, who] = await Promise.all([
    db.from("gallery_albums").select(`${ALBUM_COLS}, schools(timezone)`).eq("id", item.album_id).maybeSingle(),
    guardianKids(db, guardianId),
  ]);
  const a = album as unknown as (Album & { schools: { timezone: string } | null }) | null;
  if (!a || !who || !live(a, now) || a.school_id !== item.school_id) return null;
  const tags = ((item.gallery_tags as unknown as { student_id: string }[]) ?? []).map((t) => t.student_id);
  if (!familySees(a, tags, who.kids)) return null;
  if (!(await openSchools(db, [a.school_id])).has(a.school_id)) return null;
  return { item: item as unknown as { id: string; kind: Kind; path: string; thumb_path: string | null; mime: string; sort: number }, album: a, guardianName: who.name, tz: a.schools?.timezone ?? "Africa/Lagos" };
}

/** What the view link sends: image bytes, or (for a video) a 5-minute storage link to go to. */
export async function viewItem(db: Db, itemId: string, guardianId: string, variant: Variant, now = new Date()):
  Promise<{ kind: "bytes"; data: Buffer; mime: string; filename: string | null } | { kind: "redirect"; url: string } | null> {
  const x = await itemForGuardian(db, itemId, guardianId, now);
  if (!x) return null;
  if (variant === "download" && !x.album.allow_download) return null;
  const bucket = db.storage.from(GALLERY_BUCKET);
  const ext = x.item.path.split(".").pop() ?? "jpg";
  const filename = variant === "download" ? downloadName(x.album.title, x.item.sort + 1, ext) : null;
  if (variant === "thumb") {
    if (!x.item.thumb_path) return null;
    const { data } = await bucket.download(x.item.thumb_path);
    return data ? { kind: "bytes", data: Buffer.from(await data.arrayBuffer()), mime: "image/jpeg", filename: null } : null;
  }
  if (x.item.kind === "video") {
    const { data } = await bucket.createSignedUrl(x.item.path, 300, filename ? { download: filename } : undefined);
    return data?.signedUrl ? { kind: "redirect", url: data.signedUrl } : null;
  }
  const { data } = await bucket.download(x.item.path);
  if (!data) return null;
  const bytes = Buffer.from(await data.arrayBuffer());
  // With downloads off, the parent's name and the date go across the photo.
  const out = x.album.allow_download ? bytes : await watermark(bytes, watermarkText(x.guardianName, now, x.tz));
  return { kind: "bytes", data: out, mime: "image/jpeg", filename };
}

/** A parent reports an item they can see: hidden for everyone at once, until a school admin reviews it. */
export async function reportItem(db: Db, guardianIds: string[], itemId: string, reason: string, now = new Date()): Promise<boolean> {
  for (const g of guardianIds) {
    const x = await itemForGuardian(db, itemId, g, now);
    if (!x) continue;
    const { error } = await db.from("gallery_reports").insert({ item_id: itemId, school_id: x.album.school_id, guardian_id: g, reason });
    if (error) return false;
    await db.from("gallery_items").update({ hidden_at: now.toISOString() }).eq("id", itemId);
    return true;
  }
  return false;
}

/** A school admin's answer to a report: show it again, or delete it. */
export async function reviewGalleryReport(db: Db, user: Staff, reportId: string, decision: "restore" | "delete"): Promise<{ ok: true; itemId: string } | Fail> {
  if (!isAdminRole(user.role)) return { ok: false, error: "Only a school admin can review reports." };
  const { data: rep } = await db.from("gallery_reports").select("id, item_id").eq("id", reportId).eq("school_id", user.schoolId).is("reviewed_at", null).maybeSingle();
  if (!rep) return { ok: false, error: "This report has already been reviewed." };
  const itemId = rep.item_id as string;
  if (decision === "delete") {
    const r = await deleteItem(db, user, itemId);
    if (!r.ok) return r;
  } else {
    await db.from("gallery_reports").update({ reviewed_by: user.id, reviewed_at: new Date().toISOString(), decision }).eq("item_id", itemId).is("reviewed_at", null);
    await db.from("gallery_items").update({ hidden_at: null }).eq("id", itemId);
  }
  return { ok: true, itemId };
}

/** A parent said no to photos: the child is untagged everywhere in the gallery. */
export async function removeGalleryTags(db: Db, studentId: string): Promise<number> {
  const { data } = await db.from("gallery_tags").delete().eq("student_id", studentId).select("item_id");
  return (data ?? []).length;
}

/**
 * Run by the send job: deletes albums whose time is up (files and rows), and the tags of any child who no longer
 * has photo consent. Logs counts only.
 */
export async function cleanupGallery(db: Db, now = new Date(), onlySchool: string | null = null): Promise<{ expired: number; untagged: number }> {
  const out = { expired: 0, untagged: 0 };
  let q1 = db.from("gallery_albums").select("id, school_id").eq("status", "published").lt("expires_at", now.toISOString()).limit(100);
  if (onlySchool) q1 = q1.eq("school_id", onlySchool);
  const { data: expired } = await q1;
  for (const a of expired ?? []) if (await deleteAlbum(db, a.school_id as string, a.id as string)) out.expired++;

  let q2 = db.from("gallery_tags").select("student_id").limit(5000);
  if (onlySchool) q2 = q2.eq("school_id", onlySchool);
  const { data: tagged } = await q2;
  for (const sid of new Set((tagged ?? []).map((t) => t.student_id as string))) {
    const { data: ok } = await db.rpc("media_consent_ok", { p_student: sid });
    if (ok === false) out.untagged += await removeGalleryTags(db, sid);
  }
  if (out.expired + out.untagged) console.info("gallery cleanup", out);
  return out;
}
