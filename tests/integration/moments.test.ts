/**
 * Moments (phase 6a) against a real Supabase project (throwaway school, cleaned up, files included): photo consent,
 * taking, tagging, per-child copies, the parent's watermarked 5-minute link, reports and deleting.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/moments.test.ts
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

const tag = `moments-${Date.now()}`;
const pw = `Mo-${randomUUID()}A1`;
const ids: Record<string, string> = {};
const logins: string[] = [];
let db: SupabaseClient;
let mo: typeof import("@/lib/moments-server");
let lib: typeof import("@/lib/moments");
let teacher: { id: string; schoolId: string; role: string };

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function photo(): Promise<Buffer> {
  const w = 640, h = 480, raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) % 251;
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg().toBuffer();
}
const view = async (link: string) => (await import("@/app/api/moments/view/route")).GET(new NextRequest(`http://localhost${link}`));

describe.skipIf(!enabled)("Moments", () => {
  beforeAll(async () => {
    mo = await import("@/lib/moments-server");
    lib = await import("@/lib/moments");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: tag });
    for (const f of ["moments", "class_updates", "class_mode"]) await db.from("school_features").upsert({ school_id: ids.school, feature: f, enabled: true }, { onConflict: "school_id,feature" });
    for (const who of ["teacher", "other"] as const) {
      const email = `${tag}-${who}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      ids[who] = data.user!.id;
      await db.from("users").insert({ id: data.user!.id, email, name: who, role: "teacher", school_id: ids.school });
    }
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1", class_teacher_id: ids.teacher });
    let n = 0;
    for (const [k, first] of [["ada", "Ada"], ["tobi", "Tobi"], ["kemi", "Kemi"]] as const) {
      ids[k] = await ins("students", { school_id: ids.school, admission_no: `M-${k}`, first_name: first, last_name: "Obi", class_id: ids.jss1 });
      ids[`${k}_mum`] = await ins("guardians", { school_id: ids.school, name: `${first}mum Obi`, phone: `+23400000002${++n}` });
      await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids[k], guardian_id: ids[`${k}_mum`] });
    }
    // Ada has two guardians: mum says yes; dad hasn't answered.
    ids.ada_dad = await ins("guardians", { school_id: ids.school, name: "Adadad Obi", phone: "+2340000000299" });
    await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids.ada, guardian_id: ids.ada_dad });
    teacher = { id: ids.teacher!, schoolId: ids.school!, role: "teacher" };
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    if (ids.school) {
      const { data: ms } = await db.from("moments").select("id").eq("school_id", ids.school);
      for (const m of ms ?? []) await mo.deleteMoment(db, ids.school, m.id as string);
      await db.from("schools").delete().eq("id", ids.school);
    }
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("consent: any yes counts unless anyone says no; only a guardian's own child", async () => {
    expect(await mo.setMediaConsent(db, { guardianIds: [ids.tobi_mum!], studentId: ids.ada!, schoolId: ids.school!, answer: "yes" })).toBe(false);
    expect(await mo.setMediaConsent(db, { guardianIds: [ids.ada_mum!], studentId: ids.ada!, schoolId: ids.school!, answer: "yes" })).toBe(true);
    expect(await mo.setMediaConsent(db, { guardianIds: [ids.tobi_mum!], studentId: ids.tobi!, schoolId: ids.school!, answer: "yes" })).toBe(true);
    // Kemi: no answer.
    const kids = await mo.taggableChildren(db, ids.school!, ids.jss1!);
    expect(Object.fromEntries(kids.map((k) => [k.first, k.consent]))).toEqual({ Ada: true, Kemi: false, Tobi: true });
  });

  it("only the class's teachers take Moments, within the daily limit", async () => {
    expect(await mo.momentClasses(db, { id: ids.other!, schoolId: ids.school!, role: "teacher" })).toEqual([]);
    expect(await mo.momentClasses(db, { id: ids.other!, schoolId: ids.school!, role: "school_admin" })).toEqual([]); // teachers only by default
    const r = await mo.createMoment(db, { user: teacher, classId: ids.jss1!, place: "classroom", caption: null, photo: await photo(), tz: "Africa/Lagos" });
    if (!r.ok) throw new Error(r.error);
    ids.moment = r.id;
    const { data: m } = await db.from("moments").select("status, width, height, original_path").eq("id", r.id).single();
    expect(m).toMatchObject({ status: "draft", width: 640, height: 480 });
    await db.from("moments_settings").insert({ school_id: ids.school, per_class_per_day: 1 });
    const second = await mo.createMoment(db, { user: teacher, classId: ids.jss1!, place: "sports", caption: null, photo: await photo(), tz: "Africa/Lagos" });
    expect(second).toMatchObject({ ok: false });
  });

  it("tagging refuses a child without consent; sharing makes one copy per tagged child", async () => {
    const bad = await mo.saveTags(db, { user: teacher, momentId: ids.moment!, tags: [{ studentId: ids.kemi!, x: 0.5, y: 0.5, r: 0.1 }] });
    expect(bad).toMatchObject({ ok: false });
    const direct = await db.from("moment_tags").insert({ moment_id: ids.moment, student_id: ids.kemi, school_id: ids.school, x: 0.5, y: 0.5, r: 0.1 });
    expect(direct.error).not.toBeNull(); // the database refuses too
    expect(await mo.saveTags(db, { user: teacher, momentId: ids.moment!, tags: [{ studentId: ids.ada!, x: 0.3, y: 0.4, r: 0.1 }, { studentId: ids.tobi!, x: 0.7, y: 0.4, r: 0.1 }] })).toEqual({ ok: true });
    expect(await mo.shareMoment(db, { user: { id: ids.other!, schoolId: ids.school!, role: "teacher" }, momentId: ids.moment!, caption: null })).toMatchObject({ ok: false });
    expect(await mo.shareMoment(db, { user: teacher, momentId: ids.moment!, caption: "Science practical" })).toEqual({ ok: true, copies: 2 });
    const { data: m } = await db.from("moments").select("status, caption, expires_at, shared_at").eq("id", ids.moment).single();
    expect(m).toMatchObject({ status: "shared", caption: "Science practical" });
    expect(Date.parse(m!.expires_at as string) - Date.parse(m!.shared_at as string)).toBe(30 * 86_400_000);
  });

  it("a parent sees only their own child's copy, watermarked, through a 5-minute link", async () => {
    const ok = await view(lib.signView(ids.moment!, ids.ada!, ids.ada_mum!));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/jpeg");
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    // Ada's dad (no answer of his own) can still see Ada: one guardian's yes counts.
    expect((await view(lib.signView(ids.moment!, ids.ada!, ids.ada_dad!))).status).toBe(200);
    // Tobi's mum can't use a link for Ada, and Kemi (untagged) has no copy.
    expect((await view(lib.signView(ids.moment!, ids.ada!, ids.tobi_mum!))).status).toBe(404);
    expect((await view(lib.signView(ids.moment!, ids.kemi!, ids.kemi_mum!))).status).toBe(404);
    // A changed or expired link is refused.
    const q = lib.signView(ids.moment!, ids.ada!, ids.ada_mum!).replace(/sig=[^&]+/, "sig=bad");
    expect((await view(q)).status).toBe(403);
    // The timeline gives the parent their own link.
    const { loadTimelines } = await import("@/lib/timeline-server");
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
    const [day] = await loadTimelines(db, ids.ada!, today, today, new Date(), { guardianId: ids.ada_mum! });
    expect(day!.items.find((i) => i.kind === "moment")).toMatchObject({ title: "Moment: Science practical", momentId: ids.moment });
  });

  it("a 'no' removes the child's copy at once", async () => {
    expect(await mo.setMediaConsent(db, { guardianIds: [ids.ada_dad!], studentId: ids.ada!, schoolId: ids.school!, answer: "no" })).toBe(true);
    expect((await db.from("moment_tags").select("student_id").eq("moment_id", ids.moment)).data!.map((t) => t.student_id)).toEqual([ids.tobi]);
    expect((await view(lib.signView(ids.moment!, ids.ada!, ids.ada_mum!))).status).toBe(404);
    const { data: c } = await db.from("media_consents").select("answer, withdrawn_at").eq("guardian_id", ids.ada_dad).single();
    expect(c).toMatchObject({ answer: "no", withdrawn_at: null }); // he never said yes
  });

  it("a parent's report hides it for everyone; only a tagged child's parent can report", async () => {
    expect(await mo.reportMoment(db, { guardianIds: [ids.kemi_mum!], momentId: ids.moment!, reason: "not mine" })).toBe(false);
    expect(await mo.reportMoment(db, { guardianIds: [ids.tobi_mum!], momentId: ids.moment!, reason: "Please check the background" })).toBe(true);
    expect((await db.from("moments").select("status").eq("id", ids.moment).single()).data!.status).toBe("hidden");
    expect((await view(lib.signView(ids.moment!, ids.tobi!, ids.tobi_mum!))).status).toBe(404);
  });

  it("nothing is readable through the API; deleting removes the files", async () => {
    const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
    await c.auth.signInWithPassword({ email: `${tag}-teacher@example.com`, password: pw });
    for (const t of ["moments", "moment_tags", "media_consents", "moment_reports"]) expect((await c.from(t).select("*").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await c.storage.from("moments").list(ids.school!)).data ?? []).toHaveLength(0);
    const { data: before } = await db.storage.from("moments").list(`${ids.school}/${ids.moment}`);
    expect((before ?? []).map((f) => f.name).sort()).toEqual(["original.jpg", `${ids.tobi}.jpg`].sort());
    expect(await mo.deleteMoment(db, ids.school!, ids.moment!)).toBe(true);
    expect((await db.storage.from("moments").list(`${ids.school}/${ids.moment}`)).data ?? []).toHaveLength(0);
    expect((await db.from("moments").select("id").eq("id", ids.moment)).data).toHaveLength(0);
  });
});
