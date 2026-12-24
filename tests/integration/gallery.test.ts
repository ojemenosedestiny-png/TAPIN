/**
 * Step 8 part G, the media gallery, against the real database: two throwaway schools, deleted after (with their
 * files). Nothing is sent to anyone.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/gallery.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import sharp from "sharp";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;
const tag = `gallery-test-${Date.now()}`;
const pw = `Ga-${randomUUID()}A1`;

let db: SupabaseClient;
let gs: typeof import("@/lib/gallery-server");
const ids: Record<string, string> = {};
const logins: string[] = [];
const clients: Record<string, SupabaseClient> = {};
const staff = (key: string, school = "A") => ({ id: ids[key]!, schoolId: ids[school]!, role: key.startsWith("director") ? "director" : "teacher" });

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function login(key: string, row: Record<string, unknown>) {
  const email = `${tag}-${key}@example.com`;
  const { data: u, error: e0 } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  if (e0) throw new Error(e0.message);
  logins.push(u.user!.id);
  const { error: e1 } = await db.from("users").insert({ id: u.user!.id, email, name: key, ...row });
  if (e1) throw new Error(e1.message);
  ids[key] = u.user!.id;
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  clients[key] = c;
}
async function photo(seed = 1): Promise<Buffer> {
  const w = 800, h = 600, raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761 + seed * 97) % 251;
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg().toBuffer();
}
/** The browser's two steps, done here with the one-time link. */
async function upload(user: ReturnType<typeof staff>, album: string, seed = 1) {
  const s = await gs.startItem(db, user, album, `p${seed}.jpg`, "image/jpeg", 50_000);
  if (!s.ok) throw new Error(s.error);
  const { error } = await db.storage.from("gallery").uploadToSignedUrl(s.path, s.token, await photo(seed), { contentType: "image/jpeg" });
  if (error) throw new Error(error.message);
  const f = await gs.finishItem(db, user, album, s.path, null);
  if (!f.ok) throw new Error(f.error);
  return f.id;
}
const fam = (...kids: string[]) => ({
  guardianIds: kids.map((k) => ids[`${k}_mum`]!),
  kids: kids.map((k) => ({ student_id: ids[k]!, school_id: ids[k === "bola" ? "B" : "A"]!, class_id: ids[k === "kemi" ? "p2" : k === "bola" ? "pB" : "p1"]!, guardian_id: ids[`${k}_mum`]! })),
});
const titles = async (...kids: string[]) => (await gs.familyAlbums(db, fam(...kids))).map((a) => a.title).sort();
const view = async (link: string) => (await import("@/app/api/gallery/view/route")).GET(new NextRequest(`http://localhost${link}`));

describe.skipIf(!enabled)("media gallery", () => {
  beforeAll(async () => {
    gs = await import("@/lib/gallery-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "premium", timezone: "Africa/Lagos" });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium", timezone: "Africa/Lagos" });
    ids.p1 = await ins("classes", { school_id: ids.A, name: "Primary 1" });
    ids.p2 = await ins("classes", { school_id: ids.A, name: "Primary 2" });
    ids.pB = await ins("classes", { school_id: ids.B, name: "Primary 1" });
    let n = 0;
    for (const [k, school, cls] of [["ada", "A", "p1"], ["tobi", "A", "p1"], ["kemi", "A", "p2"], ["bola", "B", "pB"]] as const) {
      ids[k] = await ins("students", { school_id: ids[school], class_id: ids[cls], first_name: k, last_name: "Test", admission_no: `${tag}-${k}` });
      ids[`${k}_mum`] = await ins("guardians", { school_id: ids[school], name: `${k}mum Test`, phone: `+23470009${String(Date.now() % 1e5).padStart(5, "0")}${++n}` });
      await db.from("student_guardians").insert({ school_id: ids[school], student_id: ids[k], guardian_id: ids[`${k}_mum`] });
    }
    const mo = await import("@/lib/moments-server");
    for (const [k, school, answer] of [["ada", "A", "yes"], ["tobi", "A", "yes"], ["kemi", "A", "no"], ["bola", "B", "yes"]] as const) {
      expect(await mo.setMediaConsent(db, { guardianIds: [ids[`${k}_mum`]!], studentId: ids[k]!, schoolId: ids[school]!, answer })).toBe(true);
    }
    await login("director", { role: "director", school_id: ids.A });
    await login("media", { role: "teacher", school_id: ids.A });
    await login("teacher", { role: "teacher", school_id: ids.A });
    await login("directorB", { role: "director", school_id: ids.B });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const s of [ids.A, ids.B].filter(Boolean)) {
      const { data } = await db.from("gallery_albums").select("id").eq("school_id", s);
      for (const a of data ?? []) await gs.deleteAlbum(db, s!, a.id as string);
      await db.from("schools").delete().eq("id", s!);
    }
    for (const id of logins) await db.auth.admin.deleteUser(id);
  }, 120_000);

  it("the media team: set by the director, staff of this school only", async () => {
    expect(await gs.isGalleryEditor(db, staff("director"))).toBe(true);
    expect(await gs.isGalleryEditor(db, staff("media"))).toBe(false);
    expect((await gs.saveGallerySettings(db, ids.A!, ids.director!, { keepMonths: 12, team: [ids.directorB!] })).ok).toBe(false);
    expect((await gs.saveGallerySettings(db, ids.A!, ids.director!, { keepMonths: 12, team: [ids.media!] })).ok).toBe(true);
    expect(await gs.isGalleryEditor(db, staff("media"))).toBe(true);
    expect(await gs.isGalleryEditor(db, staff("teacher"))).toBe(false);
    const r = await gs.createAlbum(db, staff("teacher"), { title: "Nope", note: null, eventDate: "2027-01-20", audience: "school", classId: null, allowDownload: false });
    expect(r.ok).toBe(false);
    // The database refuses someone from another school too.
    expect((await db.from("gallery_team").insert({ school_id: ids.A, user_id: ids.directorB })).error).not.toBeNull();
  });

  it("albums, uploads, tags (consent checked), publishing", async () => {
    const m = staff("media");
    const make = async (title: string, audience: "school" | "class" | "tagged", allowDownload = false) => {
      const r = await gs.createAlbum(db, m, { title, note: null, eventDate: "2027-01-20", audience, classId: audience === "class" ? ids.p1! : null, allowDownload });
      if (!r.ok) throw new Error(r.error);
      return r.id;
    };
    ids.school_album = await make("Sports day", "school");
    ids.class_album = await make("P1 trip", "class", true);
    ids.tagged_album = await make("Prize giving", "tagged");
    // Another school's class can't be chosen.
    expect((await gs.createAlbum(db, m, { title: "X", note: null, eventDate: "2027-01-20", audience: "class", classId: ids.pB!, allowDownload: false })).ok).toBe(false);
    // Nothing to publish yet.
    expect((await gs.publishAlbum(db, m, ids.school_album, true)).ok).toBe(false);

    ids.s1 = await upload(m, ids.school_album, 1);
    ids.c1 = await upload(m, ids.class_album, 2);
    ids.t1 = await upload(m, ids.tagged_album, 3);
    ids.t2 = await upload(m, ids.tagged_album, 4);
    const item = (await db.from("gallery_items").select("width, height, thumb_path, mime").eq("id", ids.s1).single()).data!;
    expect(item).toMatchObject({ width: 800, height: 600, mime: "image/jpeg" });
    expect(item.thumb_path).toMatch(/\.thumb\.jpg$/);
    // An upload path outside the album is refused.
    expect((await gs.finishItem(db, m, ids.class_album, `${ids.A}/${ids.school_album}/${randomUUID()}.jpg`, null)).ok).toBe(false);
    // A second school's director can't touch it.
    expect(await gs.editableAlbum(db, staff("directorB", "B"), ids.school_album)).toBeNull();
    expect((await gs.startItem(db, staff("directorB", "B"), ids.school_album, "x.jpg", "image/jpeg", 1000)).ok).toBe(false);

    // Tags: only children with consent, at this school.
    expect((await gs.setTags(db, m, ids.t1, [ids.kemi!])).ok).toBe(false);
    expect((await gs.setTags(db, m, ids.t1, [ids.bola!])).ok).toBe(false);
    expect((await db.from("gallery_tags").insert({ item_id: ids.t1, student_id: ids.kemi, school_id: ids.A })).error).not.toBeNull();
    expect((await db.from("gallery_tags").insert({ item_id: ids.t1, student_id: ids.bola, school_id: ids.A })).error).not.toBeNull();
    expect((await gs.publishAlbum(db, m, ids.tagged_album, false)).ok).toBe(false); // nobody tagged yet
    expect((await gs.setTags(db, m, ids.t1, [ids.ada!])).ok).toBe(true);
    expect((await gs.setTags(db, m, ids.t2, [ids.tobi!])).ok).toBe(true);

    // The "no photos" list: Kemi, by name, for the whole school; not for Primary 1.
    expect((await gs.noPhotoChildren(db, ids.A!, null)).saidNo.map((k) => k.id)).toEqual([ids.kemi]);
    expect((await gs.noPhotoChildren(db, ids.A!, ids.p1!)).saidNo).toEqual([]);
    expect((await gs.publishAlbum(db, m, ids.school_album, false)).ok).toBe(false);
    expect((await db.from("gallery_albums").update({ status: "published", published_at: new Date().toISOString(), expires_at: "2030-01-01" }).eq("id", ids.school_album)).error).not.toBeNull();
    for (const a of [ids.school_album, ids.class_album]) expect((await gs.publishAlbum(db, m, a, true)).ok).toBe(true);
    expect((await gs.publishAlbum(db, m, ids.tagged_album, false)).ok).toBe(true);
    const pub = (await db.from("gallery_albums").select("expires_at, published_at, consent_confirmed_by").eq("id", ids.school_album).single()).data!;
    expect(new Date(pub.expires_at as string).getTime() - new Date(pub.published_at as string).getTime()).toBeGreaterThan(360 * 86_400_000);
    expect(pub.consent_confirmed_by).toBe(ids.media);
    // Who sees it can't change while published.
    expect((await gs.updateAlbum(db, m, ids.school_album, { title: "Sports day", note: null, eventDate: "2027-01-20", audience: "tagged", classId: null, allowDownload: false })).ok).toBe(false);
  }, 120_000);

  it("each family sees only what's theirs", async () => {
    expect(await titles("ada")).toEqual(["P1 trip", "Prize giving", "Sports day"]);
    expect(await titles("tobi")).toEqual(["P1 trip", "Prize giving", "Sports day"]);
    expect(await titles("kemi")).toEqual(["Sports day"]);
    expect(await titles("bola")).toEqual([]);
    // In the tagged album, Ada's mum sees Ada's photo only.
    const v = await gs.familyAlbum(db, fam("ada"), ids.tagged_album!);
    expect(v?.items.map((i) => i.id)).toEqual([ids.t1]);
    expect(await gs.familyAlbum(db, fam("kemi"), ids.class_album!)).toBeNull();
    expect(await gs.familyAlbum(db, fam("bola"), ids.school_album!)).toBeNull();
  });

  it("the view link: watermarked when downloads are off; downloads only when allowed; another family is refused", async () => {
    const { signItem } = await import("@/lib/gallery-link");
    const full = await view(signItem(ids.s1!, ids.ada_mum!, "full"));
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("image/jpeg");
    expect(full.headers.get("cache-control")).toContain("no-store");
    const stored = (await db.storage.from("gallery").download((await db.from("gallery_items").select("path").eq("id", ids.s1).single()).data!.path as string)).data!;
    expect(Buffer.from(await full.arrayBuffer()).equals(Buffer.from(await stored.arrayBuffer()))).toBe(false); // the name was added
    expect((await view(signItem(ids.s1!, ids.ada_mum!, "download"))).status).toBe(404);
    const dl = await view(signItem(ids.c1!, ids.ada_mum!, "download"));
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-disposition")).toMatch(/^attachment; filename="P1 trip 1\.jpg"/);
    expect((await view(signItem(ids.c1!, ids.kemi_mum!, "full"))).status).toBe(404); // not her class
    expect((await view(signItem(ids.t1!, ids.tobi_mum!, "thumb"))).status).toBe(404); // not his child
    expect((await view(signItem(ids.s1!, ids.bola_mum!, "thumb"))).status).toBe(404); // another school
    const forged = signItem(ids.s1!, ids.ada_mum!, "full").replace(ids.ada_mum!, ids.bola_mum!);
    expect((await view(forged)).status).toBe(403);
  });

  it("walls: nothing through the API, no files without the server", async () => {
    for (const k of ["director", "media", "directorB"]) {
      for (const t of ["gallery_albums", "gallery_items", "gallery_tags", "gallery_team", "gallery_reports", "gallery_settings"]) {
        expect((await clients[k]!.from(t).select("*")).data ?? []).toEqual([]);
      }
    }
    expect((await clients.director!.from("gallery_albums").update({ status: "draft" }).eq("id", ids.school_album!).select("id")).data ?? []).toEqual([]);
    const path = (await db.from("gallery_items").select("path").eq("id", ids.s1).single()).data!.path as string;
    expect((await clients.director!.storage.from("gallery").download(path)).error).not.toBeNull();
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.storage.from("gallery").download(path)).error).not.toBeNull();
    expect((await anon.from("gallery_albums").select("id")).data ?? []).toEqual([]);
  });

  it("a report hides it for everyone until a school admin answers", async () => {
    expect(await gs.reportItem(db, [ids.bola_mum!], ids.s1!, "Not my school")).toBe(false);
    expect(await gs.reportItem(db, [ids.kemi_mum!], ids.s1!, "My child is in this")).toBe(true);
    expect(await titles("ada")).toEqual(["P1 trip", "Prize giving"]);
    const { data: rep } = await db.from("gallery_reports").select("id").eq("item_id", ids.s1).is("reviewed_at", null).single();
    expect((await gs.reviewGalleryReport(db, staff("media"), rep!.id as string, "restore")).ok).toBe(false); // teachers can't
    expect((await gs.reviewGalleryReport(db, staff("directorB", "B"), rep!.id as string, "restore")).ok).toBe(false);
    expect((await gs.reviewGalleryReport(db, staff("director"), rep!.id as string, "restore")).ok).toBe(true);
    expect(await titles("ada")).toEqual(["P1 trip", "Prize giving", "Sports day"]);
  });

  it("a parent saying no untags their child everywhere", async () => {
    const mo = await import("@/lib/moments-server");
    expect(await mo.setMediaConsent(db, { guardianIds: [ids.tobi_mum!], studentId: ids.tobi!, schoolId: ids.A!, answer: "no" })).toBe(true);
    expect((await db.from("gallery_tags").select("item_id").eq("student_id", ids.tobi)).data).toEqual([]);
    expect(await titles("tobi")).toEqual(["P1 trip", "Sports day"]);
  });

  it("module off hides everything, for families and the view link", async () => {
    const { signItem } = await import("@/lib/gallery-link");
    await db.from("school_modules").upsert({ school_id: ids.A, module: "media_gallery", enabled: false });
    try {
      expect(await gs.galleryOn(db, ids.A!)).toBe(false);
      expect(await titles("ada")).toEqual([]);
      expect(await gs.familyAlbum(db, fam("ada"), ids.school_album!)).toBeNull();
      expect((await view(signItem(ids.s1!, ids.ada_mum!, "thumb"))).status).toBe(404);
    } finally {
      await db.from("school_modules").delete().eq("school_id", ids.A!).eq("module", "media_gallery");
    }
    expect(await titles("ada")).toEqual(["P1 trip", "Prize giving", "Sports day"]);
  });

  it("albums past their time are deleted with their files", async () => {
    const { data: files } = await db.from("gallery_items").select("path, thumb_path").eq("album_id", ids.class_album);
    await db.from("gallery_albums").update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", ids.class_album);
    const r = await gs.cleanupGallery(db, new Date(), ids.A!);
    expect(r.expired).toBe(1);
    expect((await db.from("gallery_albums").select("id").eq("id", ids.class_album)).data).toEqual([]);
    for (const f of files ?? []) expect((await db.storage.from("gallery").download(f.path as string)).error).not.toBeNull();
  });
});
