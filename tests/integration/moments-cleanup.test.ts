/**
 * Moments, phase 6b against a real Supabase project (throwaway school, cleaned up, files included): the scheduled
 * deletions and the wrap-up line.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/moments-cleanup.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import sharp from "sharp";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `moments-clean-${Date.now()}`;
const ids: Record<string, string> = {};
const logins: string[] = [];
let db: SupabaseClient;
let mo: typeof import("@/lib/moments-server");
let teacher: { id: string; schoolId: string; role: string };

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const photo = () => sharp({ create: { width: 400, height: 300, channels: 3, background: "#7a9" } }).jpeg().toBuffer();
const files = async (momentId: string) => ((await db.storage.from("moments").list(`${ids.school}/${momentId}`)).data ?? []).map((f) => f.name).sort();
async function shared(tagged: string[]): Promise<string> {
  const r = await mo.createMoment(db, { user: teacher, classId: ids.jss1!, place: "classroom", caption: null, photo: await photo(), tz: "Africa/Lagos" });
  if (!r.ok) throw new Error(r.error);
  await mo.saveTags(db, { user: teacher, momentId: r.id, tags: tagged.map((s) => ({ studentId: s, x: 0.5, y: 0.5, r: 0.1 })) });
  const s = await mo.shareMoment(db, { user: teacher, momentId: r.id, caption: null });
  if (!s.ok) throw new Error(s.error);
  return r.id;
}

describe.skipIf(!enabled)("Moments: deletions and the wrap-up", () => {
  beforeAll(async () => {
    mo = await import("@/lib/moments-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: tag });
    await db.from("school_features").upsert({ school_id: ids.school, feature: "moments", enabled: true }, { onConflict: "school_id,feature" });
    await db.from("moments_settings").insert({ school_id: ids.school, per_class_per_day: 10 });
    const email = `${tag}-teacher@example.com`;
    const { data } = await db.auth.admin.createUser({ email, password: `Mc-${randomUUID()}A1`, email_confirm: true });
    logins.push(data.user!.id);
    await db.from("users").insert({ id: data.user!.id, email, name: "teacher", role: "teacher", school_id: ids.school });
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1", class_teacher_id: data.user!.id });
    teacher = { id: data.user!.id, schoolId: ids.school!, role: "teacher" };
    for (const [k, first] of [["ada", "Ada"], ["tobi", "Tobi"]] as const) {
      ids[k] = await ins("students", { school_id: ids.school, admission_no: `C-${k}`, first_name: first, last_name: "Obi", class_id: ids.jss1 });
      ids[`${k}_mum`] = await ins("guardians", { school_id: ids.school, name: `${first}mum`, phone: `+2340000000${k === "ada" ? "31" : "32"}0` });
      await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids[k], guardian_id: ids[`${k}_mum`] });
      await mo.setMediaConsent(db, { guardianIds: [ids[`${k}_mum`]!], studentId: ids[k]!, schoolId: ids.school!, answer: "yes" });
    }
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

  it("the wrap-up mentions today's Moments for the child", async () => {
    ids.fresh = await shared([ids.ada!]);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
    const { data } = await db.rpc("day_class_text", { p_student: ids.ada, p_class: ids.jss1, p_date: today, p_tz: "Africa/Lagos" });
    expect(data).toBe("1 new Moment");
    const { data: none } = await db.rpc("day_class_text", { p_student: ids.tobi, p_class: ids.jss1, p_date: today, p_tz: "Africa/Lagos" });
    expect(none).toBeNull();
  });

  it("originals go after 24 hours; unshared drafts go entirely; expired Moments go; hidden ones wait for review", async () => {
    const old = new Date(Date.now() - 25 * 3_600_000).toISOString();
    ids.kept = await shared([ids.tobi!]);
    await db.from("moments").update({ created_at: old }).eq("id", ids.kept);
    const draft = await mo.createMoment(db, { user: teacher, classId: ids.jss1!, place: "sports", caption: null, photo: await photo(), tz: "Africa/Lagos" });
    if (!draft.ok) throw new Error(draft.error);
    await db.from("moments").update({ created_at: old }).eq("id", draft.id);
    ids.expired = await shared([ids.tobi!]);
    await db.from("moments").update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", ids.expired);
    ids.hidden = await shared([ids.tobi!]);
    await mo.reportMoment(db, { guardianIds: [ids.tobi_mum!], momentId: ids.hidden!, reason: "please check" });
    await db.from("moments").update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", ids.hidden);

    const r = await mo.cleanupMoments(db, new Date(), ids.school);
    expect(r).toEqual({ originals: 1, drafts: 1, expired: 1, withdrawn: 0 });
    expect(await files(ids.kept!)).toEqual([`${ids.tobi}.jpg`]); // the copy stays, the original is gone
    expect((await db.from("moments").select("original_path, original_deleted_at").eq("id", ids.kept).single()).data!.original_path).toBeNull();
    expect((await db.from("moments").select("id").in("id", [draft.id, ids.expired!])).data).toHaveLength(0);
    expect(await files(draft.id)).toEqual([]);
    expect(await files(ids.expired!)).toEqual([]);
    expect((await db.from("moments").select("status").eq("id", ids.hidden).single()).data!.status).toBe("hidden");
    // Tags can no longer be changed once the original is gone.
    expect(await mo.saveTags(db, { user: teacher, momentId: ids.kept!, tags: [] })).toMatchObject({ ok: false });
  });

  it("copies of a child without consent are removed by the sweep too", async () => {
    // As if a second guardian's "no" arrived some other way: only the sweep catches it.
    ids.tobi_dad = await ins("guardians", { school_id: ids.school, name: "Tobidad", phone: "+2340000000330" });
    await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids.tobi, guardian_id: ids.tobi_dad });
    await db.from("media_consents").insert({ guardian_id: ids.tobi_dad, student_id: ids.tobi, school_id: ids.school, answer: "no" });
    const r = await mo.cleanupMoments(db, new Date(), ids.school);
    expect(r.withdrawn).toBeGreaterThan(0);
    expect((await db.from("moment_tags").select("moment_id").eq("student_id", ids.tobi)).data).toHaveLength(0);
    expect(await files(ids.kept!)).toEqual([]);
    expect((await db.from("moment_tags").select("moment_id").eq("student_id", ids.ada)).data).toHaveLength(1); // Ada untouched
  });
});
