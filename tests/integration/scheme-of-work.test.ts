/**
 * The scheme of work against the real database (migration 20270117000001): today's lesson and carry-forward, two
 * schools kept apart, nothing written from the browser, the module switch, and the private file store.
 * Two throwaway schools, deleted after.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/scheme-of-work.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { todaysLesson } from "@/lib/scheme-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `scheme-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
let db: SupabaseClient, teacherA: SupabaseClient, teacherB: SupabaseClient;
const schools: string[] = [], logins: string[] = [], files: string[] = [];
let classA = "", subjectA = "", termA = "", schemeA = "";
const weeks: Record<number, string> = {};

async function school(name: string): Promise<string> {
  const { data, error } = await db.from("schools").insert({ name: `${tag} ${name}`, plan: "premium" }).select("id").single();
  if (error) throw new Error(error.message);
  schools.push(data.id);
  return data.id;
}
async function teacher(schoolId: string, who: string): Promise<SupabaseClient> {
  const email = `${tag}-${who}@example.com`;
  const { data: u } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  logins.push(u.user!.id);
  await db.from("users").insert({ id: u.user!.id, email, name: `Teacher ${who}`, role: "teacher", school_id: schoolId });
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  return c;
}

describe.skipIf(!enabled)("scheme of work", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { error: ready } = await db.from("academic_terms").select("id").limit(1);
    if (ready) throw new Error("Run the database update (20270117000001_scheme_of_work) first.");
    const A = await school("A"), B = await school("B");
    classA = (await db.from("classes").insert({ school_id: A, name: "JSS1A" }).select("id").single()).data!.id;
    subjectA = (await db.from("subjects").insert({ school_id: A, name: "Maths" }).select("id").single()).data!.id;
    termA = (await db.from("academic_terms").insert({ school_id: A, name: "First term", starts_on: "2027-01-04", ends_on: "2027-04-02", break_starts: "2027-02-15", break_ends: "2027-02-19" }).select("id").single()).data!.id;
    schemeA = (await db.from("schemes").insert({ school_id: A, term_id: termA, class_id: classA, subject_id: subjectA }).select("id").single()).data!.id;
    for (const n of [1, 2, 7]) {
      weeks[n] = (await db.from("scheme_weeks").insert({ school_id: A, scheme_id: schemeA, week_no: n, topic: `Topic ${n}`, objectives: [`Objective ${n}`], notes: "## Intro\nHello" }).select("id").single()).data!.id;
    }
    await db.from("scheme_resources").insert({ school_id: A, week_id: weeks[2], kind: "link", title: "Video", url: "https://www.youtube.com/watch?v=x" });
    // Another school's teacher, with a class and term of its own.
    await db.from("academic_terms").insert({ school_id: B, name: "First term", starts_on: "2027-01-04", ends_on: "2027-04-02" });
    teacherA = await teacher(A, "a");
    teacherB = await teacher(B, "b");
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    if (files.length) await db.storage.from("lesson-resources").remove(files);
    for (const id of schools) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("opens the right week's lesson, skipping the mid-term break", async () => {
    const w2 = await todaysLesson(db, classA, subjectA, "2027-01-13");
    expect(w2).toMatchObject({ reason: null, week_no: 2, topic: "Topic 2", carried_forward: false, status: "draft" });
    expect(w2!.resources).toHaveLength(1);
    expect((await todaysLesson(db, classA, subjectA, "2027-02-17"))!.reason).toBe("break");
    expect((await todaysLesson(db, classA, subjectA, "2027-02-23"))!.topic).toBe("Topic 7");
    expect((await todaysLesson(db, classA, subjectA, "2027-01-20"))!.reason).toBe("no_week");
  });

  it("carries a partly covered topic forward until it is covered", async () => {
    const { data: staff } = await db.from("staff").insert({ school_id: schools[0], name: "Mr T" }).select("id").single();
    const lesson = (week: string, coverage: string, at: string) => db.from("lessons").insert({
      school_id: schools[0], staff_id: staff!.id, class_id: classA, subject_id: subjectA, class_name: "JSS1A", subject_name: "Maths",
      date: at.slice(0, 10), started_at: at, ended_at: new Date(Date.parse(at) + 40 * 60_000).toISOString(), status: "closed", scheme_week_id: week, coverage,
    });
    expect((await lesson(weeks[1], "partial", "2027-01-05T09:00:00Z")).error).toBeNull();
    const carried = await todaysLesson(db, classA, subjectA, "2027-01-13");
    expect(carried).toMatchObject({ topic: "Topic 1", carried_forward: true, lesson_week_no: 1, week_no: 2 });
    await lesson(weeks[1], "full", "2027-01-12T09:00:00Z");
    expect((await todaysLesson(db, classA, subjectA, "2027-01-13"))!.topic).toBe("Topic 2");
  });

  it("lets the school's teachers read, and nobody write from the browser", async () => {
    expect((await teacherA.from("schemes").select("id")).data).toHaveLength(1);
    expect((await teacherA.from("scheme_weeks").select("id")).data).toHaveLength(3);
    const { data: changed } = await teacherA.from("scheme_weeks").update({ topic: "Changed" }).eq("id", weeks[1]).select("id");
    expect(changed ?? []).toHaveLength(0);
    expect((await teacherA.from("schemes").insert({ school_id: schools[0], term_id: termA, class_id: classA, subject_id: subjectA })).error).not.toBeNull();
    expect((await teacherA.rpc("todays_lesson", { p_class: classA, p_subject: subjectA })).error).not.toBeNull();
  });

  it("keeps two schools apart", async () => {
    expect((await teacherB.from("schemes").select("id")).data).toHaveLength(0);
    expect((await teacherB.from("scheme_weeks").select("id")).data).toHaveLength(0);
    expect((await teacherB.from("academic_terms").select("id")).data).toHaveLength(1);
    expect((await db.from("scheme_weeks").insert({ school_id: schools[1], scheme_id: schemeA, week_no: 9, topic: "Wrong school" })).error).not.toBeNull();
  });

  it("hides everything when the module is off", async () => {
    await db.from("schools").update({ plan: "standard" }).eq("id", schools[0]);
    try {
      expect((await teacherA.from("schemes").select("id")).data).toHaveLength(0);
      expect((await todaysLesson(db, classA, subjectA, "2027-01-13"))!.reason).toBe("off");
    } finally {
      await db.from("schools").update({ plan: "premium" }).eq("id", schools[0]);
    }
  });

  it("keeps files private, in the school's own folder", async () => {
    const path = `${schools[0]}/${schemeA}/${weeks[2]}/${randomUUID()}.pdf`;
    const { data: up, error } = await db.storage.from("lesson-resources").createSignedUploadUrl(path);
    expect(error).toBeNull();
    const { error: upErr } = await teacherA.storage.from("lesson-resources").uploadToSignedUrl(up!.path, up!.token, new Blob(["%PDF-1.4 test"], { type: "application/pdf" }), { contentType: "application/pdf" });
    expect(upErr).toBeNull();
    files.push(path);
    expect((await teacherA.storage.from("lesson-resources").download(path)).error).not.toBeNull();
    expect((await db.storage.from("lesson-resources").createSignedUrl(path, 60)).data?.signedUrl).toBeTruthy();
    const bad = `${schools[0]}/x/${randomUUID()}.exe`;
    const { data: up2 } = await db.storage.from("lesson-resources").createSignedUploadUrl(bad);
    const { error: exeErr } = await teacherA.storage.from("lesson-resources").uploadToSignedUrl(up2!.path, up2!.token, new Blob(["MZ"], { type: "application/x-msdownload" }), { contentType: "application/x-msdownload" });
    expect(exeErr).not.toBeNull();
    expect((await db.from("scheme_resources").insert({ school_id: schools[0], week_id: weeks[2], kind: "file", title: "x", path: `${schools[1]}/x.pdf`, mime: "application/pdf", size_bytes: 10 })).error).not.toBeNull();
  });
});
