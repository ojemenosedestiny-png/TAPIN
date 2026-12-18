/**
 * Class readers and missing-child alerts against a real Supabase project (throwaway school, cleaned up).
 * Messages are only queued. The 5-minute job runs for a fixed Friday so times are predictable.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/class-reader.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const hex = () => `04${Math.random().toString(16).slice(2, 14).toUpperCase().padEnd(12, "0")}`;
const UID = { ada: hex(), tobi: hex(), bola: hex(), teacher: hex() };
const PHONE = `+234700007${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const DIRECTOR = `+234700006${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const DAY = "2027-01-08"; // a Friday
const at = (hm: string) => new Date(`${DAY}T${hm}:00+01:00`).toISOString();
const ids: Record<string, string> = {};
const READER_TOKEN = generateDeviceToken();
let db: SupabaseClient;
let srv: typeof import("@/lib/class-reader-server");
let device: { id: string; classId: string | null; sharedRoom: boolean; school: { id: string; name: string; logo_url: null; timezone: string; resumption_time: string; closing_time: string } };
let n = 0;
const cid = () => `reader-${Date.now()}-${++n}`;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const job = async (hm: string) => {
  const { data, error } = await db.rpc("check_missing_children", { p_now: at(hm), p_school: ids.school });
  if (error) throw new Error(error.message);
  return data as number;
};

describe.skipIf(!enabled)("class readers and missing-child alerts", () => {
  beforeAll(async () => {
    srv = await import("@/lib/class-reader-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const name = `reader-test-${Date.now()}`;
    ids.school = await ins("schools", { name, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "14:00" });
    await db.from("school_features").insert(["class_mode", "missing_child"].map((feature) => ({ school_id: ids.school, feature, enabled: true })));
    await db.from("lesson_settings").upsert({ school_id: ids.school, director_phone: DIRECTOR });
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    ids.jss2 = await ins("classes", { school_id: ids.school, name: "JSS2" });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "R-1", first_name: "Ada", last_name: "Obi", class_id: ids.jss1 });
    ids.tobi = await ins("students", { school_id: ids.school, admission_no: "R-2", first_name: "Tobi", last_name: "Obi", class_id: ids.jss1 });
    ids.bola = await ins("students", { school_id: ids.school, admission_no: "R-3", first_name: "Bola", last_name: "Ade", class_id: ids.jss2 });
    ids.teacher = await ins("staff", { school_id: ids.school, name: "Grace Ade" });
    ids.maths = await ins("subjects", { school_id: ids.school, name: "Maths" });
    await ins("subjects", { school_id: ids.school, name: "Art" });
    await db.from("teacher_assignments").insert({ school_id: ids.school, staff_id: ids.teacher, class_id: ids.jss1, subject_id: ids.maths });
    ids.mum = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    await db.from("student_guardians").insert([ids.ada, ids.tobi].map((s) => ({ school_id: ids.school, student_id: s, guardian_id: ids.mum })));
    for (const [who, type] of [["ada", "student"], ["tobi", "student"], ["bola", "student"], ["teacher", "staff"]] as const) {
      await ins("cards", { school_id: ids.school, uid: UID[who], holder_type: type, holder_id: ids[who] });
    }
    ids.reader = await ins("devices", { school_id: ids.school, name: "JSS1 reader", token_hash: hashDeviceToken(READER_TOKEN), class_id: ids.jss1 });
    device = { id: ids.reader, classId: ids.jss1, sharedRoom: false, school: { id: ids.school, name, logo_url: null, timezone: "Africa/Lagos", resumption_time: "07:45", closing_time: "14:00" } };
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  });

  it("only works as a class reader, and shows its class", async () => {
    const req = (path: string) => new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${READER_TOKEN}` } });
    const pos = await (await import("@/app/api/pos/route")).GET(req("/api/pos"));
    expect(pos.status).toBe(403);
    expect((await pos.json()).error).toMatch(/class reader/);
    const res = await (await import("@/app/api/reader/route")).GET(req("/api/reader"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.class.name).toBe("JSS1");
    expect(body.students.map((s: { first: string }) => s.first)).toEqual(["Ada", "Tobi"]);
    expect(body.students[0].initial).toBe("O");
    expect(JSON.stringify(body)).not.toContain(PHONE);
    expect(JSON.stringify(body)).not.toContain("Obi"); // no surnames on the device
    expect(body.photos).toBeUndefined();
  });

  it("records a student tap once, and refuses (and logs) other classes and unknown cards", async () => {
    const client = cid();
    const r = await srv.readerTap(db, device, { uid: UID.ada, clientId: client, tappedAt: new Date(), offline: false });
    expect(r).toMatchObject({ kind: "student", first: "Ada", initial: "O", gate: "not_in", action: "in" });
    const again = await srv.readerTap(db, device, { uid: UID.ada, clientId: client, tappedAt: new Date(), offline: true });
    expect(again).toMatchObject({ kind: "student", action: "same" });
    const soon = await srv.readerTap(db, device, { uid: UID.ada, clientId: cid(), tappedAt: new Date(), offline: false });
    expect(soon).toMatchObject({ kind: "student", action: "same" }); // two taps within 60 seconds are one
    expect((await db.from("class_taps").select("id").eq("student_id", ids.ada)).data).toHaveLength(1);
    expect(await srv.readerTap(db, device, { uid: UID.bola, clientId: cid(), tappedAt: new Date(), offline: false })).toMatchObject({ kind: "other_class", className: "JSS2" });
    const { data: logged } = await db.from("audit_logs").select("entity_id, details").eq("school_id", ids.school).eq("action", "class_tap.wrong_room");
    expect(logged).toHaveLength(1);
    expect(logged![0]).toMatchObject({ entity_id: ids.bola, details: { device_id: ids.reader, expected_class: ids.jss1 } });
    expect(JSON.stringify(logged)).not.toContain("Bola");
    expect((await db.from("class_taps").select("id").eq("student_id", ids.bola)).data).toHaveLength(0);
    expect(await srv.readerTap(db, device, { uid: hex(), clientId: cid(), tappedAt: new Date(), offline: false })).toMatchObject({ kind: "unknown" });
  });

  it("a teacher's tap starts and ends a lesson; taps during it belong to it", async () => {
    const t = await srv.readerTap(db, device, { uid: UID.teacher, clientId: cid(), tappedAt: new Date(), offline: false });
    if (t.kind !== "staff") throw new Error("expected staff");
    expect(t.subjects[0]!.name).toBe("Maths"); // their own subject first
    expect(t.lesson).toBeNull();
    const staffId = srv.verifyStaffTap(t.token, device.id);
    expect(staffId).toBe(ids.teacher);
    const started = await srv.startReaderLesson(db, device, staffId!, ids.maths!);
    if (!started.ok) throw new Error(started.error);
    expect(started.lesson).toMatchObject({ subject: "Maths", teacher: "Grace Ade" });
    await srv.readerTap(db, device, { uid: UID.tobi, clientId: cid(), tappedAt: new Date(), offline: false });
    const { data: tap } = await db.from("class_taps").select("lesson_id").eq("student_id", ids.tobi).single();
    expect(tap!.lesson_id).toBe(started.lesson.id);
    const boot = await srv.readerBoot(db, { ...device, name: "JSS1 reader" });
    expect(boot!.lesson?.subject).toBe("Maths");
    expect(await srv.endReaderLesson(db, device, staffId!)).toBe(true);
    const { data: lesson } = await db.from("lessons").select("status, class_id").eq("id", started.lesson.id).single();
    expect(lesson).toMatchObject({ status: "closed", class_id: ids.jss1 });
  });

  it("raises a missing-child alert, tells parents if not cleared, and sends the all-clear", async () => {
    await db.from("attendance").insert([
      { school_id: ids.school, holder_type: "student", holder_id: ids.ada, date: DAY, sign_in_at: at("07:40") },
      { school_id: ids.school, holder_type: "student", holder_id: ids.tobi, date: DAY, sign_in_at: at("07:45") },
    ]);
    await db.from("class_taps").insert({ school_id: ids.school, class_id: ids.jss1, student_id: ids.tobi, device_id: ids.reader, date: DAY, tapped_at: at("08:02"), client_id: cid() });
    expect(await job("08:10")).toBe(0);
    expect(await job("08:15")).toBe(1);
    expect(await job("08:20")).toBe(0);
    const { data: alert } = await db.from("missing_alerts").select("id, status, parent_told_at").eq("student_id", ids.ada).eq("date", DAY).single();
    expect(alert).toMatchObject({ status: "open", parent_told_at: null });
    const { data: note } = await db.from("notifications").select("message, class_id").eq("school_id", ids.school).eq("kind", "missing_child").single();
    expect(note!.class_id).toBe(ids.jss1);
    expect(note!.message).toMatch(/^Ada Obi \(JSS1\) tapped in at the gate at 7:40 AM/);
    expect((await db.from("sms_logs").select("id").eq("school_id", ids.school).eq("type", "missing_child").eq("phone", DIRECTOR)).data).toHaveLength(1);

    await job("08:25");
    const { data: told } = await db.from("sms_logs").select("message").eq("school_id", ids.school).eq("type", "missing_parent").single();
    expect(told!.message).toMatch(/^Ada tapped in at the gate at 7:40 AM but hasn't checked into class yet\./);

    expect(await srv.resolveMissing(db, { schoolId: ids.school, studentId: ids.ada, date: DAY, alertId: alert!.id, reason: "with_me", deviceId: ids.reader, userId: null })).toBe(true);
    expect((await db.from("missing_alerts").select("status, clear_reason").eq("id", alert!.id).single()).data).toMatchObject({ status: "cleared", clear_reason: "with_me" });
    const { data: clear } = await db.from("sms_logs").select("message").eq("school_id", ids.school).eq("type", "missing_clear").single();
    expect(clear!.message).toMatch(/Ada has been found and is with their teacher\.$/);
    expect(await srv.resolveMissing(db, { schoolId: ids.school, studentId: ids.ada, date: DAY, alertId: alert!.id, reason: "with_me", deviceId: ids.reader, userId: null })).toBe(false);
  });

  it("a tap while in means leaving: the child says why, and taps back in", async () => {
    // A child with no taps yet. Offline taps keep the reader's time, so the steps are spaced out in the last half hour.
    ids.kemi = await ins("students", { school_id: ids.school, admission_no: "R-4", first_name: "Kemi", last_name: "Bello", class_id: ids.jss1 });
    const kemiUid = hex();
    await ins("cards", { school_id: ids.school, uid: kemiUid, holder_type: "student", holder_id: ids.kemi });
    const base = Date.now() - 30 * 60_000;
    const tap = (min: number, outReason?: "toilet") => srv.readerTap(db, device, { uid: kemiUid, clientId: cid(), tappedAt: new Date(base + min * 60_000), offline: true, outReason });
    expect(await tap(0)).toMatchObject({ action: "in" });
    expect(await tap(10)).toMatchObject({ action: "choose_out" }); // nothing recorded yet
    expect(await tap(10, "toilet")).toMatchObject({ action: "out", reason: "toilet" });
    expect(await tap(10.5)).toMatchObject({ action: "same" });
    expect(await tap(16)).toMatchObject({ action: "in" });
    const { data: rows } = await db.from("class_taps").select("direction, reason, source").eq("student_id", ids.kemi).order("tapped_at");
    expect(rows).toEqual([
      { direction: "in", reason: null, source: "tap" },
      { direction: "out", reason: "toilet", source: "tap" },
      { direction: "in", reason: null, source: "tap" },
    ]);
  });

  it("the teacher marks a child; 'absent' doesn't count as in class", async () => {
    const { data: staffLesson } = await db.from("lessons").select("id").eq("class_id", ids.jss1).eq("status", "open");
    expect(staffLesson ?? []).toHaveLength(0);
    expect(await srv.markStudent(db, device, ids.bola, "with_me")).toMatchObject({ ok: false }); // not in this class
    expect(await srv.markStudent(db, device, ids.tobi, "absent")).toEqual({ ok: true });
    const { data: mark } = await db.from("class_taps").select("direction, reason, source").eq("student_id", ids.tobi).eq("source", "teacher").single();
    expect(mark).toEqual({ direction: "out", reason: "absent", source: "teacher" });
    // The database refuses mismatched rows (e.g. a card tap "out" without a reason).
    const bad = await db.from("class_taps").insert({ school_id: ids.school, class_id: ids.jss1, student_id: ids.tobi, date: DAY, tapped_at: at("10:00"), client_id: cid(), direction: "out", source: "tap" });
    expect(bad.error?.code).toBe("23514");
  });

  it("a teacher's absent mark doesn't clear a missing-child alert, but 'excused' does", async () => {
    const day = "2027-01-15"; // a Friday
    const t = (hm: string) => new Date(`${day}T${hm}:00+01:00`).toISOString();
    await db.from("attendance").insert({ school_id: ids.school, holder_type: "student", holder_id: ids.tobi, date: day, sign_in_at: t("07:40") });
    // The reader was used that day (Ada tapped) and the teacher marked Tobi absent before the check.
    const { error: insErr } = await db.from("class_taps").insert([
      { school_id: ids.school, class_id: ids.jss1, student_id: ids.ada, device_id: ids.reader, date: day, tapped_at: t("08:01"), client_id: cid(), direction: "in", reason: null, source: "tap" },
      { school_id: ids.school, class_id: ids.jss1, student_id: ids.tobi, device_id: ids.reader, date: day, tapped_at: t("08:05"), client_id: cid(), direction: "out", reason: "absent", source: "teacher" },
    ]);
    expect(insErr).toBeNull();
    const { error } = await db.rpc("check_missing_children", { p_now: t("08:16"), p_school: ids.school });
    expect(error).toBeNull();
    const { data: alert } = await db.from("missing_alerts").select("id, status").eq("student_id", ids.tobi).eq("date", day).single();
    expect(alert!.status).toBe("open");
    expect(await srv.resolveMissing(db, { schoolId: ids.school, studentId: ids.tobi, date: day, reason: "excused", deviceId: ids.reader, userId: null })).toBe(true);
    expect((await db.from("missing_alerts").select("status, clear_reason").eq("id", alert!.id).single()).data).toEqual({ status: "cleared", clear_reason: "excused" });
  });

  it("a shared-room reader takes the class whose lesson started there", async () => {
    const roomToken = generateDeviceToken();
    ids.lab = await ins("devices", { school_id: ids.school, name: "Science lab", token_hash: hashDeviceToken(roomToken), shared_room: true });
    const lab = { ...device, id: ids.lab, classId: null, sharedRoom: true };
    const req = new NextRequest("http://localhost/api/reader", { headers: { authorization: `Bearer ${roomToken}` } });
    const res = await (await import("@/app/api/reader/route")).GET(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ room: "Science lab", class: null, students: [] });
    expect(await srv.readerTap(db, lab, { uid: UID.bola, clientId: cid(), tappedAt: new Date(), offline: false })).toEqual({ kind: "no_lesson" });

    const t = await srv.readerTap(db, lab, { uid: UID.teacher, clientId: cid(), tappedAt: new Date(), offline: false });
    if (t.kind !== "staff") throw new Error("expected staff");
    expect(t.classes.map((c) => c.name)).toEqual(["JSS1", "JSS2"]); // their own class first
    expect(await srv.startReaderLesson(db, lab, ids.teacher, ids.maths!)).toMatchObject({ ok: false });
    const started = await srv.startReaderLesson(db, lab, ids.teacher, ids.maths!, ids.jss2);
    if (!started.ok) throw new Error(started.error);
    expect(await srv.readerTap(db, lab, { uid: UID.bola, clientId: cid(), tappedAt: new Date(), offline: false })).toMatchObject({ kind: "student", action: "in" });
    expect(await srv.readerTap(db, lab, { uid: UID.ada, clientId: cid(), tappedAt: new Date(), offline: false })).toMatchObject({ kind: "other_class" });
    const { data: tap } = await db.from("class_taps").select("class_id, device_id, lesson_id").eq("student_id", ids.bola).single();
    expect(tap).toEqual({ class_id: ids.jss2, device_id: ids.lab, lesson_id: started.lesson.id });
    const boot = await srv.readerBoot(db, { ...lab, name: "Science lab" });
    expect(boot).toMatchObject({ room: "Science lab", class: { name: "JSS2" } });
    // The JSS1 reader doesn't see the lab's lesson as its own.
    expect((await srv.readerBoot(db, { ...device, name: "JSS1 reader" }))!.lesson).toBeNull();
    expect(await srv.endReaderLesson(db, lab, ids.teacher)).toBe(true);
    expect((await srv.readerBoot(db, { ...lab, name: "Science lab" }))!.class).toBeNull();
    // A device can't be both a class reader and a shared room.
    const both = await db.from("devices").insert({ school_id: ids.school, name: "x", token_hash: hashDeviceToken(generateDeviceToken()), class_id: ids.jss1, shared_room: true });
    expect(both.error?.code).toBe("23514");
  });

  it("parents and the public can't read class taps or alerts", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("class_taps").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
    expect((await anon.from("missing_alerts").select("id").eq("school_id", ids.school)).data ?? []).toHaveLength(0);
  });
});
