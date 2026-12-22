/**
 * The lesson loop against the real database (migration 20270118000001): a teacher's tap opens the week's lesson on the
 * right board only, tap out, two schools kept apart, the module switch, offline taps, and missed and short lessons.
 * Uses today's real clock (the reader does), so it skips itself in the first and last hour of the day, Lagos time.
 * Two throwaway schools, deleted after.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/lesson-loop.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";
import { localDate, localTime } from "@/lib/time";
import { addDays, minutesOf, mondayOf, isoDay, zonedInstant } from "@/lib/lesson-loop";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const TZ = "Africa/Lagos";
const nowMin = minutesOf(localTime(new Date(), TZ));
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service && nowMin >= 60 && nowMin <= 23 * 60;

const tag = `loop-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const hex = () => `04${randomBytes(6).toString("hex").toUpperCase()}`;
const UID = { a: hex(), b: hex() };
const TOKEN = { reader: generateDeviceToken(), boardA: generateDeviceToken(), board2: generateDeviceToken(), boardB: generateDeviceToken() };
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const today = localDate(new Date(), TZ);
const monday = mondayOf(today);

let db: SupabaseClient, teacherA: SupabaseClient, teacherB: SupabaseClient;
let srv: typeof import("@/lib/class-reader-server");
let loop: typeof import("@/lib/lesson-loop-server");
const ids: Record<string, string> = {};
const logins: string[] = [];
const names: Record<string, string> = {};
type Dev = { id: string; classId: string | null; sharedRoom: boolean; classroomId: string | null; school: { id: string; name: string; logo_url: null; timezone: string; resumption_time: string; closing_time: string } };
let reader: Dev;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function teacher(schoolId: string, who: string, staffId: string): Promise<SupabaseClient> {
  const email = `${tag}-${who}@example.com`;
  const { data: u } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  logins.push(u.user!.id);
  await db.from("users").insert({ id: u.user!.id, email, name: `Teacher ${who}`, role: "teacher", school_id: schoolId, staff_id: staffId });
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  return c;
}
const boardGet = async (token: string, room: string) =>
  (await import("@/app/api/board/route")).GET(new NextRequest(`http://localhost/api/board?classroom=${room}`, { headers: { authorization: `Bearer ${token}` } }));
const openLessons = async () => (await db.from("lessons").select("id, slot_id, classroom_id, unscheduled, planned_end, period_minutes, scheme_week_id, started_at, status, coverage, flags").eq("school_id", ids.A).eq("status", "open")).data ?? [];

describe.skipIf(!enabled)("the lesson loop", () => {
  beforeAll(async () => {
    srv = await import("@/lib/class-reader-server");
    loop = await import("@/lib/lesson-loop-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { error: ready } = await db.from("timetable_slots").select("id").limit(1);
    if (ready) throw new Error("Run the database update (20270118000001_lesson_loop) first.");
    names.A = `${tag} School A`;
    ids.A = await ins("schools", { name: names.A, plan: "premium" });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium" });
    ids.jss1 = await ins("classes", { school_id: ids.A, name: "JSS1" });
    ids.jss2 = await ins("classes", { school_id: ids.A, name: "JSS2" });
    ids.maths = await ins("subjects", { school_id: ids.A, name: "Maths" });
    ids.english = await ins("subjects", { school_id: ids.A, name: "English" });
    ids.ada = await ins("staff", { school_id: ids.A, name: "Ada Teacher" });
    ids.bayo = await ins("staff", { school_id: ids.B, name: "Bayo Teacher" });
    await ins("cards", { school_id: ids.A, uid: UID.a, holder_type: "staff", holder_id: ids.ada });
    // This week is week 2 of the term; its maths lesson is "Fractions".
    const term = await ins("academic_terms", { school_id: ids.A, name: "Term", starts_on: addDays(monday, -7), ends_on: addDays(monday, 60) });
    const scheme = await ins("schemes", { school_id: ids.A, term_id: term, class_id: ids.jss1, subject_id: ids.maths });
    ids.week1 = await ins("scheme_weeks", { school_id: ids.A, scheme_id: scheme, week_no: 1, topic: "Whole numbers" });
    ids.week2 = await ins("scheme_weeks", { school_id: ids.A, scheme_id: scheme, week_no: 2, topic: "Fractions", objectives: ["Add halves"], notes: "## Halves\nOne of two equal parts" });
    // Rooms: JSS1's home room and a second room, each with a board; JSS1's class reader.
    ids.roomA = await ins("classrooms", { school_id: ids.A, name: "JSS1 room", class_id: ids.jss1 });
    ids.room2 = await ins("classrooms", { school_id: ids.A, name: "Lab" });
    ids.roomB = await ins("classrooms", { school_id: ids.B, name: "B room" });
    const board = (school: string, room: string, token: string) => ins("devices", { school_id: school, name: "Board", token_hash: hashDeviceToken(token), classroom_id: room, board: true, board_channel: randomBytes(24).toString("base64url") });
    await board(ids.A, ids.roomA, TOKEN.boardA);
    await board(ids.A, ids.room2, TOKEN.board2);
    await board(ids.B, ids.roomB, TOKEN.boardB);
    ids.reader = await ins("devices", { school_id: ids.A, name: "JSS1 reader", token_hash: hashDeviceToken(TOKEN.reader), class_id: ids.jss1 });
    reader = { id: ids.reader, classId: ids.jss1, sharedRoom: false, classroomId: null, school: { id: ids.A, name: names.A, logo_url: null, timezone: TZ, resumption_time: "07:45", closing_time: "23:59" } };
    // Today's periods: one that started 50 minutes ago (finished), and one that started 5 minutes ago.
    const day = isoDay(today);
    ids.p0 = await ins("periods", { school_id: ids.A, day, name: "Period 1", starts_at: hm(nowMin - 50), ends_at: hm(nowMin - 10) });
    ids.p1 = await ins("periods", { school_id: ids.A, day, name: "Period 2", starts_at: hm(nowMin - 5), ends_at: hm(Math.min(nowMin + 40, 23 * 60 + 59)) });
    ids.slotNow = await ins("timetable_slots", { school_id: ids.A, week_start: monday, period_id: ids.p1, class_id: ids.jss1, subject_id: ids.maths, staff_id: ids.ada });
    ids.slotMissed = await ins("timetable_slots", { school_id: ids.A, week_start: monday, period_id: ids.p0, class_id: ids.jss1, subject_id: ids.english, staff_id: ids.ada });
    ids.slotShort = await ins("timetable_slots", { school_id: ids.A, week_start: monday, period_id: ids.p0, class_id: ids.jss2, subject_id: ids.maths, staff_id: ids.ada });
    teacherA = await teacher(ids.A, "a", ids.ada);
    teacherB = await teacher(ids.B, "b", ids.bayo);
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const id of [ids.A, ids.B]) if (id) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("a teacher's tap opens this week's lesson on the right board only", async () => {
    const r = await srv.readerTap(db, reader, { uid: UID.a, clientId: `c-${Date.now()}`, tappedAt: new Date(), offline: false });
    expect(r).toMatchObject({ kind: "staff", started: true, mine: true, coverage: true });
    const [l] = await openLessons();
    expect(l).toMatchObject({ slot_id: ids.slotNow, classroom_id: ids.roomA, unscheduled: false, scheme_week_id: ids.week2, period_minutes: Math.min(45, 23 * 60 + 59 - (nowMin - 5)) });
    expect(new Date(l!.planned_end!).getTime()).toBe(zonedInstant(today, hm(Math.min(nowMin + 40, 23 * 60 + 59)), TZ).getTime());

    const res = await boardGet(TOKEN.boardA, ids.roomA);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lesson).toMatchObject({ subject: "Maths", topic: "Fractions", weekNo: 2, objectives: ["Add halves"] });
    expect(body.lesson.slides[0].title).toBe("Halves");
    const other = await (await boardGet(TOKEN.board2, ids.room2)).json();
    expect(other.lesson).toBeNull();
    // A board only opens its own room, and a board's token isn't a reader's.
    expect((await boardGet(TOKEN.board2, ids.roomA)).status).toBe(403);
    const asReader = await (await import("@/app/api/reader/route")).GET(new NextRequest("http://localhost/api/reader", { headers: { authorization: `Bearer ${TOKEN.boardA}` } }));
    expect(asReader.status).toBe(403);
  });

  it("taps out with coverage, and the board goes back to idle", async () => {
    expect(await srv.endReaderLesson(db, reader, ids.ada, null, { coverage: "partial", coverageNote: "Finish adding quarters" })).toBe(true);
    const { data: l } = await db.from("lessons").select("status, coverage, coverage_note, ended_at").eq("slot_id", ids.slotNow).single();
    expect(l).toMatchObject({ status: "closed", coverage: "partial", coverage_note: "Finish adding quarters" });
    const body = await (await boardGet(TOKEN.boardA, ids.roomA)).json();
    expect(body.lesson).toBeNull();
    expect(body.classroom.name).toBe("JSS1 room");
  });

  it("starts any other lesson unscheduled", async () => {
    const tap = await srv.readerTap(db, reader, { uid: UID.a, clientId: `c-${Date.now()}`, tappedAt: new Date(), offline: false });
    expect(tap).toMatchObject({ kind: "staff", started: true });
    const started = await srv.startReaderLesson(db, reader, ids.ada, ids.english, null);
    expect(started.ok).toBe(true);
    const [l] = await openLessons();
    // The subject was changed within five minutes: the same lesson, now unscheduled.
    expect(l).toMatchObject({ unscheduled: true, slot_id: null, classroom_id: ids.roomA });
    expect(await srv.endReaderLesson(db, reader, ids.ada, null, { coverage: "full" })).toBe(true);
  });

  it("syncs a teacher's taps made while the reader was offline, once", async () => {
    const t1 = new Date(Date.now() - 3 * 60_000);
    expect(await srv.syncStaffTap(db, reader, { uid: UID.a, tappedAt: t1 })).toBe("started");
    const [l] = await openLessons();
    expect(new Date(l!.started_at).getTime()).toBe(t1.getTime());
    expect(l!.slot_id).toBe(ids.slotNow);
    expect(await srv.syncStaffTap(db, reader, { uid: UID.a, tappedAt: t1 })).toBe("same");
    expect(await srv.syncStaffTap(db, reader, { uid: UID.a, tappedAt: new Date(Date.now() - 60_000) })).toBe("ended");
    expect(await openLessons()).toHaveLength(0);
    expect(await srv.syncStaffTap(db, reader, { uid: hex(), tappedAt: new Date() })).toBe("ignored");
  });

  it("records a missed lesson after 15 minutes, and flags a short one", async () => {
    const p0end = zonedInstant(today, hm(nowMin - 10), TZ);
    // JSS2's maths ran 10 minutes of a 40-minute period and was left open.
    await ins("lessons", {
      school_id: ids.A, staff_id: ids.ada, class_id: ids.jss2, subject_id: ids.maths, class_name: "JSS2", subject_name: "Maths", date: today,
      started_at: new Date(p0end.getTime() - 10 * 60_000).toISOString(), slot_id: ids.slotShort, planned_end: p0end.toISOString(), period_minutes: 40,
    });
    const { error } = await db.rpc("run_lesson_loop", { p_now: new Date().toISOString(), p_school: ids.A });
    expect(error).toBeNull();
    const { data: short } = await db.from("lessons").select("status, flags, ended_at").eq("slot_id", ids.slotShort).single();
    expect(short!.status).toBe("auto_closed");
    expect(short!.flags).toEqual(expect.arrayContaining(["short", "auto_closed"]));
    expect(new Date(short!.ended_at).getTime()).toBe(p0end.getTime());
    const { data: missed } = await db.from("missed_lessons").select("slot_id, status, subject_name").eq("school_id", ids.A);
    expect(missed).toEqual([{ slot_id: ids.slotMissed, status: "missed", subject_name: "English" }]);
    await db.rpc("run_lesson_loop", { p_now: new Date().toISOString(), p_school: ids.A });
    expect((await db.from("missed_lessons").select("id").eq("school_id", ids.A)).data).toHaveLength(1);
  });

  it("keeps two schools apart", async () => {
    expect((await teacherA.from("timetable_slots").select("id")).data).toHaveLength(3);
    expect((await teacherA.from("periods").select("id")).data).toHaveLength(2);
    expect((await teacherB.from("timetable_slots").select("id")).data).toHaveLength(0);
    expect((await teacherB.from("classrooms").select("id")).data).toHaveLength(1);
    expect((await teacherB.from("missed_lessons").select("id")).data).toHaveLength(0);
    expect((await teacherA.from("board_state").select("classroom_id")).data).toHaveLength(0); // admins only
    expect((await db.from("board_state").insert({ classroom_id: ids.roomA, school_id: ids.B })).error).not.toBeNull();
    expect((await db.from("timetable_slots").insert({ school_id: ids.B, week_start: monday, period_id: ids.p1, class_id: ids.jss2, subject_id: ids.maths })).error).not.toBeNull();
    expect((await boardGet(TOKEN.boardB, ids.roomA)).status).toBe(403);
    expect((await teacherA.from("timetable_slots").update({ subject_id: null }).eq("id", ids.slotNow).select("id")).data ?? []).toHaveLength(0);
    expect((await teacherA.rpc("run_lesson_loop", {})).error).not.toBeNull();
  });

  it("hides everything when the module is off", async () => {
    await db.from("schools").update({ plan: "standard" }).eq("id", ids.A);
    try {
      expect((await teacherA.from("timetable_slots").select("id")).data).toHaveLength(0);
      expect((await boardGet(TOKEN.boardA, ids.roomA)).status).toBe(409);
      const tap = await srv.readerTap(db, reader, { uid: UID.a, clientId: `c-${Date.now()}`, tappedAt: new Date(), offline: false });
      expect(tap).toMatchObject({ kind: "staff", started: false, coverage: false });
      expect(await openLessons()).toHaveLength(0);
      expect(await srv.syncStaffTap(db, reader, { uid: UID.a, tappedAt: new Date() })).toBe("ignored");
      expect(await loop.loopOn(db, ids.A)).toBe(false);
    } finally {
      await db.from("schools").update({ plan: "premium" }).eq("id", ids.A);
    }
  });
});
