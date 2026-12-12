import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { localDate } from "@/lib/time";
import { normaliseUid } from "@/lib/nfc";
import { PHOTO_BUCKET } from "@/lib/photos";
import { lessonFlags, minutesBetween } from "@/lib/lessons";
import { tillCardUid } from "@/lib/pos-server";
import { missingClearText, type ClearReason, type ReaderLesson, type ReaderStudent } from "@/lib/class-reader";
import type { KioskDevice } from "@/lib/kiosk-auth";

type Db = SupabaseClient;
type Device = Pick<KioskDevice, "id" | "classId" | "school">;

/** How long a teacher has to choose a subject after tapping their card. */
export const STAFF_TAP_MS = 2 * 60_000;
/** Offline taps older than this aren't accepted (the day has moved on). */
const MAX_OFFLINE_MS = 12 * 60 * 60_000;

// ------------------------------------------------------------------ the teacher's tap, proved for the next request

function staffTapKey(): string {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return `class-reader:${k}`;
}
export function signStaffTap(staffId: string, deviceId: string, now = Date.now()): string {
  const exp = now + STAFF_TAP_MS;
  const mac = createHmac("sha256", staffTapKey()).update(`${staffId}.${deviceId}.${exp}`).digest("base64url");
  return `${staffId}.${exp}.${mac}`;
}
/** The staff member whose card was tapped on this reader in the last two minutes, or null. */
export function verifyStaffTap(token: string, deviceId: string, now = Date.now()): string | null {
  const [staffId, expRaw, mac] = token.split(".");
  if (!staffId || !expRaw || !mac || !/^[0-9a-f-]{36}$/i.test(staffId)) return null;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < now) return null;
  const want = createHmac("sha256", staffTapKey()).update(`${staffId}.${deviceId}.${exp}`).digest("base64url");
  const a = Buffer.from(mac);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b) ? staffId : null;
}

// ------------------------------------------------------------------ what the reader shows

async function openLesson(db: Db, classId: string, date: string) {
  const { data } = await db.from("lessons").select("id, staff_id, subject_name, started_at, staff(name)")
    .eq("class_id", classId).eq("date", date).eq("status", "open").order("started_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}

export type ReaderBoot = {
  school: { name: string; logo_url: string | null };
  device: { name: string };
  class: { id: string; name: string };
  lesson: ReaderLesson | null;
  students: ReaderStudent[];
  now: string;
};

export async function readerBoot(db: Db, device: Device & { name: string }): Promise<ReaderBoot | null> {
  const school = device.school;
  const classId = device.classId!;
  const date = localDate(new Date(), school.timezone);
  const { data: cls } = await db.from("classes").select("id, name").eq("id", classId).eq("school_id", school.id).maybeSingle();
  if (!cls) return null;
  const { data: students } = await db.from("students").select("id, first_name, last_name").eq("class_id", classId).eq("status", "active").order("first_name").limit(200);
  const ids = (students ?? []).map((s) => s.id as string);
  const [{ data: cards }, { data: att }, { data: taps }, { data: alerts }, lesson] = await Promise.all([
    ids.length ? db.from("cards").select("uid, holder_id").eq("school_id", school.id).eq("holder_type", "student").eq("status", "active").in("holder_id", ids) : Promise.resolve({ data: [] }),
    ids.length ? db.from("attendance").select("holder_id, sign_in_at, sign_out_at").eq("holder_type", "student").eq("date", date).in("holder_id", ids) : Promise.resolve({ data: [] }),
    db.from("class_taps").select("student_id, tapped_at").eq("class_id", classId).eq("date", date).order("tapped_at", { ascending: false }).limit(2000),
    db.from("missing_alerts").select("id, student_id").eq("class_id", classId).eq("date", date).eq("status", "open"),
    openLesson(db, classId, date),
  ]);
  const uidsOf = new Map<string, string[]>();
  for (const c of cards ?? []) uidsOf.set(c.holder_id as string, [...(uidsOf.get(c.holder_id as string) ?? []), c.uid as string]);
  const attOf = new Map((att ?? []).map((a) => [a.holder_id as string, a]));
  const lastTap = new Map<string, string>();
  for (const t of taps ?? []) if (!lastTap.has(t.student_id as string)) lastTap.set(t.student_id as string, t.tapped_at as string);
  const alertOf = new Map((alerts ?? []).map((a) => [a.student_id as string, a.id as string]));
  return {
    school: { name: school.name, logo_url: school.logo_url },
    device: { name: device.name },
    class: { id: cls.id as string, name: cls.name as string },
    lesson: lesson ? { id: lesson.id as string, subject: lesson.subject_name as string, teacher: (lesson.staff as unknown as { name: string } | null)?.name ?? "", startedAt: lesson.started_at as string } : null,
    students: (students ?? []).map((s) => {
      const a = attOf.get(s.id as string);
      return {
        id: s.id as string, first: s.first_name as string, last: s.last_name as string, uids: uidsOf.get(s.id as string) ?? [],
        gate: a?.sign_out_at ? "out" : a?.sign_in_at ? "in" : "not_in",
        tappedAt: lastTap.get(s.id as string) ?? null, alertId: alertOf.get(s.id as string) ?? null,
      };
    }),
    now: new Date().toISOString(),
  };
}

// ------------------------------------------------------------------ a tap

export type ReaderTapResult =
  | { kind: "student"; id: string; first: string; last: string; photo: string | null; gate: "in" | "out" | "not_in"; duplicate: boolean }
  | { kind: "staff"; name: string; token: string; lesson: ReaderLesson | null; mine: boolean; subjects: { id: string; name: string }[] }
  | { kind: "other_class"; first: string; className: string | null }
  | { kind: "unknown" }
  | { kind: "inactive" };

export async function readerTap(db: Db, device: Device, input: { uid: string; clientId: string; tappedAt: Date; offline: boolean }): Promise<ReaderTapResult> {
  const school = device.school;
  const classId = device.classId!;
  const raw = normaliseUid(input.uid);
  if (!raw) return { kind: "unknown" };
  const uid = await tillCardUid(db, school.id, raw);
  const { data: card } = await db.from("cards").select("holder_type, holder_id, status").eq("school_id", school.id).eq("uid", uid).maybeSingle();
  if (!card) return { kind: "unknown" };
  if (card.status !== "active") return { kind: "inactive" };
  const now = new Date();
  const tappedAt = input.offline && now.getTime() - input.tappedAt.getTime() < MAX_OFFLINE_MS && input.tappedAt <= now ? input.tappedAt : now;
  const date = localDate(tappedAt, school.timezone);

  if (card.holder_type === "staff") {
    const { data: staff } = await db.from("staff").select("id, name, status").eq("id", card.holder_id).maybeSingle();
    if (!staff || staff.status !== "active") return { kind: "inactive" };
    const [lesson, { data: assigned }, { data: all }] = await Promise.all([
      openLesson(db, classId, localDate(now, school.timezone)),
      db.from("teacher_assignments").select("subjects(id, name)").eq("staff_id", staff.id).eq("class_id", classId),
      db.from("subjects").select("id, name").eq("school_id", school.id).order("name").limit(100),
    ]);
    const mine = (assigned ?? []).flatMap((a) => (a.subjects ? [a.subjects as unknown as { id: string; name: string }] : []));
    const subjects = [...mine, ...(all ?? []).filter((s) => !mine.some((m) => m.id === s.id))] as { id: string; name: string }[];
    return {
      kind: "staff", name: staff.name as string, token: signStaffTap(staff.id as string, device.id),
      lesson: lesson ? { id: lesson.id as string, subject: lesson.subject_name as string, teacher: (lesson.staff as unknown as { name: string } | null)?.name ?? "", startedAt: lesson.started_at as string } : null,
      mine: lesson?.staff_id === staff.id, subjects,
    };
  }

  const { data: st } = await db.from("students").select("id, first_name, last_name, class_id, status, photo_url, classes(name)").eq("id", card.holder_id).maybeSingle();
  if (!st || st.status !== "active") return { kind: "inactive" };
  if (st.class_id !== classId) return { kind: "other_class", first: st.first_name as string, className: (st.classes as unknown as { name: string } | null)?.name ?? null };

  const lesson = await openLesson(db, classId, date);
  const { error } = await db.from("class_taps").insert({
    school_id: school.id, class_id: classId, student_id: st.id, device_id: device.id, lesson_id: lesson?.id ?? null,
    date, tapped_at: tappedAt.toISOString(), client_id: input.clientId, offline: input.offline,
  });
  if (error && error.code !== "23505") throw new Error(`class tap failed: ${error.message}`);
  if (!error) await resolveMissing(db, { schoolId: school.id, studentId: st.id as string, date, reason: "in_class", deviceId: device.id, userId: null });

  const [{ data: att }, photo] = await Promise.all([
    db.from("attendance").select("sign_in_at, sign_out_at").eq("holder_type", "student").eq("holder_id", st.id).eq("date", date).maybeSingle(),
    st.photo_url ? db.storage.from(PHOTO_BUCKET).createSignedUrl(st.photo_url as string, 120).then((r) => r.data?.signedUrl ?? null) : Promise.resolve(null),
  ]);
  return {
    kind: "student", id: st.id as string, first: st.first_name as string, last: st.last_name as string, photo,
    gate: att?.sign_out_at ? "out" : att?.sign_in_at ? "in" : "not_in", duplicate: error?.code === "23505",
  };
}

// ------------------------------------------------------------------ lessons from the reader

export async function startReaderLesson(db: Db, device: Device, staffId: string, subjectId: string): Promise<{ ok: true; lesson: ReaderLesson } | { ok: false; error: string }> {
  const school = device.school;
  const now = new Date();
  const date = localDate(now, school.timezone);
  const [{ data: cls }, { data: subject }, { data: staff }] = await Promise.all([
    db.from("classes").select("id, name").eq("id", device.classId!).eq("school_id", school.id).maybeSingle(),
    db.from("subjects").select("id, name").eq("id", subjectId).eq("school_id", school.id).maybeSingle(),
    db.from("staff").select("name").eq("id", staffId).eq("school_id", school.id).maybeSingle(),
  ]);
  if (!cls || !subject || !staff) return { ok: false, error: "Choose a subject." };
  // A teacher has one lesson at a time, and a class one teacher: close what's still open.
  const { data: open } = await db.from("lessons").select("id, started_at").eq("status", "open").or(`staff_id.eq.${staffId},and(class_id.eq.${cls.id},date.eq.${date})`);
  for (const l of open ?? []) await closeLesson(db, school.id, l.id as string, l.started_at as string, device.id, now);
  const { data: made, error } = await db.from("lessons").insert({
    school_id: school.id, staff_id: staffId, class_id: cls.id, subject_id: subject.id, class_name: cls.name, subject_name: subject.name,
    date, started_at: now.toISOString(), start_device_id: device.id,
  }).select("id, started_at").single();
  if (error) return { ok: false, error: "Couldn't start the lesson. Please tap your card again." };
  return { ok: true, lesson: { id: made.id as string, subject: subject.name as string, teacher: staff.name as string, startedAt: made.started_at as string } };
}

async function closeLesson(db: Db, schoolId: string, lessonId: string, startedAt: string, deviceId: string, now: Date) {
  const { data: rules } = await db.from("lesson_settings").select("min_minutes, max_minutes").eq("school_id", schoolId).maybeSingle();
  const flags = lessonFlags(minutesBetween(new Date(startedAt), now), { minMinutes: rules?.min_minutes ?? 20, maxMinutes: rules?.max_minutes ?? 90 });
  await db.from("lessons").update({ ended_at: now.toISOString(), status: "closed", flags, end_device_id: deviceId }).eq("id", lessonId).eq("status", "open");
}

export async function endReaderLesson(db: Db, device: Device, staffId: string): Promise<boolean> {
  const date = localDate(new Date(), device.school.timezone);
  const { data: open } = await db.from("lessons").select("id, staff_id, started_at").eq("class_id", device.classId!).eq("date", date).eq("status", "open");
  const mine = (open ?? []).filter((l) => l.staff_id === staffId);
  for (const l of mine) await closeLesson(db, device.school.id, l.id as string, l.started_at as string, device.id, new Date());
  return mine.length > 0;
}

// ------------------------------------------------------------------ clearing a missing-child alert

/**
 * Closes the child's open alert for the day (found in class, or a teacher marked "with me" / "sick bay"). Parents who
 * were already told get the all-clear. Returns whether an open alert was closed.
 */
export async function resolveMissing(db: Db, o: { schoolId: string; studentId: string; date: string; reason: ClearReason | "in_class"; deviceId: string | null; userId: string | null; alertId?: string; note?: string | null }): Promise<boolean> {
  let q = db.from("missing_alerts").update({
    status: o.reason === "in_class" ? "in_class" : "cleared", clear_reason: o.reason, cleared_at: new Date().toISOString(),
    cleared_by: o.userId, cleared_device: o.deviceId, note: o.note ?? null,
  }).eq("school_id", o.schoolId).eq("student_id", o.studentId).eq("status", "open");
  q = o.alertId ? q.eq("id", o.alertId) : q.eq("date", o.date);
  const { data, error } = await q.select("id, date, parent_told_at").maybeSingle();
  if (error) { console.error("missing alert clear", error); return false; }
  if (!data) return false;
  if (data.parent_told_at) {
    const [{ data: st }, { data: school }, { data: links }] = await Promise.all([
      db.from("students").select("first_name").eq("id", o.studentId).maybeSingle(),
      db.from("schools").select("name").eq("id", o.schoolId).maybeSingle(),
      db.from("student_guardians").select("guardians(id, phone)").eq("student_id", o.studentId),
    ]);
    const text = missingClearText(o.reason, (st?.first_name as string) ?? "Your child");
    const rows = (links ?? []).flatMap((l) => {
      const g = l.guardians as unknown as { id: string; phone: string } | null;
      return g ? [{
        school_id: o.schoolId, student_id: o.studentId, guardian_id: g.id, phone: g.phone, type: "missing_clear",
        message: `Good news from ${school?.name ?? "school"}: ${text}`, vars: { 1: school?.name ?? "School", 2: text },
        dedupe_key: `${o.studentId}:${data.date}:missing_clear:${g.id}`,
      }] : [];
    });
    if (rows.length) {
      const { error: e } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
      if (e) console.error("missing all-clear", e);
    }
  }
  return true;
}
