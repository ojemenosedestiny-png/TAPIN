/**
 * The school website, against the real database: two throwaway schools, deleted after (with their photos).
 * Nothing is sent to anyone.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/website.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { WEBSITE_BUCKET, contentSchema, photoFile, postSchema, sitePhotos } from "@/lib/website";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;
const tag = `website-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;

let db: SupabaseClient;
let ws: typeof import("@/lib/website-server");
const ids: Record<string, string> = {};
const logins: string[] = [];
const clients: Record<string, SupabaseClient> = {};

const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])], "p.jpg", { type: "image/jpeg" });
const words = (o: Record<string, unknown> = {}) => contentSchema.parse({
  hero_title: "Welcome to our school", hero_text: "Small classes.", video_url: "", highlights: [{ title: "Safe", text: "Gate tap", icon: "shield" }],
  about_title: "Our story", about_text: "Since 2005.", figures: [{ value: "20", label: "Years" }], programmes: [{ name: "Primary", ages: "6–11", text: "" }],
  address: "1 School Road", phone: "08031234567", email: "", hours: "", map_url: "https://maps.google.com/?q=x", sections: ["highlights", "about", "programmes", "news", "gallery", "contact"], ...o,
});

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
const count = async (key: string, table: string) => ((await clients[key]!.from(table).select("*")).data ?? []).length;

describe.skipIf(!enabled)("school website", () => {
  beforeAll(async () => {
    ws = await import("@/lib/website-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "standard", timezone: "Africa/Lagos" });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium", timezone: "Africa/Lagos" });
    await login("director", { role: "director", school_id: ids.A });
    await login("admin", { role: "school_admin", school_id: ids.A });
    await login("teacher", { role: "teacher", school_id: ids.A });
    await login("accountant", { role: "accountant", school_id: ids.A });
    await login("directorB", { role: "director", school_id: ids.B });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const s of [ids.A, ids.B].filter(Boolean)) {
      const { data: files } = await db.storage.from(WEBSITE_BUCKET).list(s!);
      if (files?.length) await db.storage.from(WEBSITE_BUCKET).remove(files.map((f) => `${s}/${f.name}`));
      await db.from("schools").delete().eq("id", s!);
    }
    for (const id of logins) await db.auth.admin.deleteUser(id);
  }, 120_000);

  it("stays on the sign-in page until published, and publishing needs a headline", async () => {
    expect(await ws.publicSite(db, ids.A!)).toBeNull();
    expect((await ws.setPublished(db, ids.A!, ids.director!, true)).ok).toBe(false);
    expect((await ws.saveContent(db, ids.A!, ids.director!, words())).ok).toBe(true);
    expect(await ws.publicSite(db, ids.A!)).toBeNull();
    expect((await ws.setPublished(db, ids.A!, ids.director!, true)).ok).toBe(true);
    const site = await ws.publicSite(db, ids.A!);
    expect(site?.content.heroTitle).toBe("Welcome to our school");
    expect(site?.content.phone).toBe("+2348031234567");
    // A published site can't lose its headline.
    expect((await ws.saveContent(db, ids.A!, ids.director!, words({ hero_title: "" }))).ok).toBe(false);
  });

  it("photos: stored in the school's folder, served only while live", async () => {
    expect((await ws.addPhoto(db, ids.A!, ids.director!, "hero", jpeg(), "")).ok).toBe(true);
    expect((await ws.addPhoto(db, ids.A!, ids.director!, "gallery", jpeg(), "Sports day")).ok).toBe(true);
    const bad = new File([new TextEncoder().encode("<svg/>")], "x.jpg", { type: "image/jpeg" });
    expect((await ws.addPhoto(db, ids.A!, ids.director!, "gallery", bad, "")).ok).toBe(false);
    const c = await ws.loadContent(db, ids.A!);
    expect(c.gallery).toHaveLength(1);
    const hero = photoFile(ids.A!, c.heroPhoto)!;
    expect(hero).toBeTruthy();
    expect(await ws.sitePhoto(db, ids.A!, hero, false)).not.toBeNull();
    // Another school's site never serves it, and a file that isn't on the site isn't served.
    expect(await ws.sitePhoto(db, ids.B!, hero, false)).toBeNull();
    expect(await ws.sitePhoto(db, ids.A!, `${randomUUID()}.jpg`, false)).toBeNull();
    // Replacing the hero deletes the old file.
    const old = c.heroPhoto!;
    expect((await ws.addPhoto(db, ids.A!, ids.director!, "hero", jpeg(), "")).ok).toBe(true);
    expect((await db.storage.from(WEBSITE_BUCKET).download(old)).error).not.toBeNull();
    // Offline: only the preview shows photos.
    expect((await ws.setPublished(db, ids.A!, ids.director!, false)).ok).toBe(true);
    const now = await ws.loadContent(db, ids.A!);
    const file = photoFile(ids.A!, now.heroPhoto)!;
    expect(await ws.sitePhoto(db, ids.A!, file, false)).toBeNull();
    expect(await ws.sitePhoto(db, ids.A!, file, true)).not.toBeNull();
    expect((await ws.setPublished(db, ids.A!, ids.director!, true)).ok).toBe(true);
    // Removing a gallery photo deletes its file.
    const g = photoFile(ids.A!, now.gallery[0]!.path)!;
    expect((await ws.removePhoto(db, ids.A!, ids.director!, "gallery", g)).ok).toBe(true);
    expect(sitePhotos(await ws.loadContent(db, ids.A!))).toHaveLength(1);
  });

  it("notices and events: only those marked for the website", async () => {
    const notice = postSchema.parse({ kind: "notice", title: "Mid-term break", body: "", event_on: "", event_time: "", place: "", on_website: true });
    const hidden = postSchema.parse({ kind: "notice", title: "Staff only", body: "", event_on: "", event_time: "", place: "", on_website: false });
    const event = postSchema.parse({ kind: "event", title: "Sports day", body: "", event_on: "2099-03-01", event_time: "09:00", place: "Field", on_website: true });
    for (const p of [notice, hidden, event]) expect((await ws.addPost(db, ids.A!, ids.director!, p)).ok).toBe(true);
    const r = await ws.addPost(db, ids.B!, ids.directorB!, notice);
    expect(r.ok).toBe(true);
    const site = await ws.publicSite(db, ids.A!);
    expect(site!.news.notices.map((p) => p.title)).toEqual(["Mid-term break"]);
    expect(site!.news.events.map((p) => p.title)).toEqual(["Sports day"]);
    // School A can't change or remove school B's post.
    expect((await ws.removePost(db, ids.A!, r.id!)).ok).toBe(false);
    expect((await ws.setPostShown(db, ids.A!, r.id!, false)).ok).toBe(false);
  });

  it("roles, walls and the module switch", async () => {
    for (const k of ["director", "admin"]) {
      expect(await count(k, "website_settings")).toBe(1);
      expect(await count(k, "website_posts")).toBe(3);
    }
    for (const k of ["teacher", "accountant"]) for (const t of ["website_settings", "website_posts"]) expect(await count(k, t)).toBe(0);
    expect(await count("directorB", "website_posts")).toBe(1);
    expect(await count("directorB", "website_settings")).toBe(0);
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("website_settings").select("school_id")).data ?? []).toEqual([]);
    // No writes from the browser, and the photos only through the server.
    const { data: changed } = await clients.director!.from("website_settings").update({ hero_title: "Hacked" }).eq("school_id", ids.A!).select("school_id");
    expect(changed ?? []).toEqual([]);
    const { error } = await clients.director!.from("website_posts").insert({ school_id: ids.A, kind: "notice", title: "x" });
    expect(error).not.toBeNull();
    const path = (await ws.loadContent(db, ids.A!)).heroPhoto!;
    expect((await clients.director!.storage.from(WEBSITE_BUCKET).download(path)).error).not.toBeNull();
    expect((await anon.storage.from(WEBSITE_BUCKET).download(path)).error).not.toBeNull();
    // Module off: the site and its photos are gone, and the dashboard reads nothing.
    await db.from("school_modules").upsert({ school_id: ids.A, module: "school_website", enabled: false });
    expect(await ws.publicSite(db, ids.A!)).toBeNull();
    expect(await ws.sitePhoto(db, ids.A!, photoFile(ids.A!, path)!, false)).toBeNull();
    expect(await count("director", "website_posts")).toBe(0);
    await db.from("school_modules").delete().eq("school_id", ids.A!).eq("module", "school_website");
    expect(await ws.publicSite(db, ids.A!)).not.toBeNull();
  });
});
