import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { localDate } from "@/lib/time";
import { normaliseUid } from "@/lib/nfc";
import { PHOTO_BUCKET, signPhotos } from "@/lib/photos";
import { lessonFlags, minutesBetween } from "@/lib/lessons";
import { tillCardUid } from "@/lib/pos-server";
import { writeAudit } from "@/lib/audit";
import { schoolHas } from "@/lib/plans";
import { isShort } from "@/lib/lesson-loop";
import { afterLessonEnd, afterLessonStart, loopColumns, loopOn, slotForTeacher } from "@/lib/lesson-loop-server";
import { releaseQuiz, revisionNote } from "@/lib/quiz-server";
import type { Slot } from "@/lib/lesson-loop";
import type { Coverage } from "@/lib/scheme";
import {
  markDirection, missingClearText, tapAction,
  type ClassState, type ClearReason, type OutReason, type ReaderLesson, type ReaderStudent, type TeacherMark,
} from "@/lib/class-reader";
import type { KioskDevice } from "@/lib/kiosk-auth";
import { closeOuting, closeSickBayVisit, openOuting, openSickBayVisit, outLimits, DEFAULT_OUT_LIMITS, type OutLimits } from "@/lib/sick-bay-server";

type Db = SupabaseClient;
type Device = Pick<KioskDevice, "id" | "classId" | "sharedRoom" | "school"> & { classroomId?: string | null };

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

// ------------------------------------------------------------------ the lesson running at this reader

type OpenLesson = { id: string; staff_id: string; class_id: string; subject_name: string; started_at: string; teacher: string };

/** A class reader's lesson is its class's open lesson; a shared room's is the lesson started on that device. */
async function openLesson(db: Db, device: Device, date: string): Promise<OpenLesson | null> {
  let q = db.from("lessons").select("id, staff_id, class_id, subject_name, started_at, staff(name)").eq("date", date).eq("status", "open");
  q = device.sharedRoom ? q.eq("start_device_id", device.id) : q.eq("class_id", device.classId!);
  const { data } = await q.order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  return {
    id: data.id as string, staff_id: data.staff_id as string, class_id: data.class_id as string, subject_name: data.subject_name as string,
    started_at: data.started_at as string, teacher: (data.staff as unknown as { name: string } | null)?.name ?? "",
  };
}
const asLesson = (l: OpenLesson): ReaderLesson => ({ id: l.id, subject: l.subject_name, teacher: l.teacher, startedAt: l.started_at });

/** The class whose children may tap here now: the reader's own class, or the class having a lesson in the shared room. */
const expectedClass = (device: Device, lesson: OpenLesson | null): string | null => (device.sharedRoom ? lesson?.class_id ?? null : device.classId);

// ------------------------------------------------------------------ what the reader shows

export type ReaderBoot = {
  school: { name: string; logo_url: string | null };
  device: { name: string };
  /** The shared room's name (the device's name), or null for a class's own reader. */
  room: string | null;
  /** The class tapping here: the reader's class, or the class with a lesson in the shared room (null when none). */
  class: { id: string; name: string } | null;
  lesson: ReaderLesson | null;
  students: ReaderStudent[];
  /** Minutes a child may be out for each reason before the teacher is alerted on this screen. */
  limits: OutLimits;
  /** Whether children see the silent "I need to talk" option after their tap (child safety on). */
  help: boolean;
  /** Whether the teacher is asked for a note for parents when ending a lesson. */
  lessonNotes: "off" | "optional" | "required";
  /** The lesson loop is on: unknown cards are kept while offline (they may be a teacher's) and tap-out asks for coverage. */
  loop?: boolean;
  /** Short-lived photo links by student id, only when asked for (never kept on the device). */
  photos?: Record<string, string>;
  now: string;
};

export async function readerBoot(db: Db, device: Device & { name: string }, opts: { photos?: boolean } = {}): Promise<ReaderBoot | null> {
  const school = device.school;
  const date = localDate(new Date(), school.timezone);
  const lesson = await openLesson(db, device, date);
  const classId = expectedClass(device, lesson);
  const base = { school: { name: school.name, logo_url: school.logo_url }, device: { name: device.name }, room: device.sharedRoom ? device.name : null, limits: DEFAULT_OUT_LIMITS, lessonNotes: await lessonNotesMode(db, school.id), help: await schoolHas(db, school.id, "child_safety"), loop: await loopOn(db, school.id), now: new Date().toISOString() };
  if (!classId) return device.sharedRoom ? { ...base, class: null, lesson: null, students: [] } : null;
  const { data: cls } = await db.from("classes").select("id, name").eq("id", classId).eq("school_id", school.id).maybeSingle();
  if (!cls) return device.sharedRoom ? { ...base, class: null, lesson: null, students: [] } : null;
  const { data: students } = await db.from("students").select("id, first_name, last_name, photo_url").eq("class_id", classId).eq("status", "active").order("first_name").limit(200);
  const ids = (students ?? []).map((s) => s.id as string);
  const [{ data: cards }, { data: att }, { data: taps }, { data: alerts }] = await Promise.all([
    ids.length ? db.from("cards").select("uid, holder_id").eq("school_id", school.id).eq("holder_type", "student").eq("status", "active").in("holder_id", ids) : Promise.resolve({ data: [] }),
    ids.length ? db.from("attendance").select("holder_id, sign_in_at, sign_out_at").eq("holder_type", "student").eq("date", date).in("holder_id", ids) : Promise.resolve({ data: [] }),
    db.from("class_taps").select("student_id, direction, reason, source, tapped_at").eq("class_id", classId).eq("date", date).order("tapped_at", { ascending: false }).limit(2000),
    db.from("missing_alerts").select("id, student_id").eq("class_id", classId).eq("date", date).eq("status", "open"),
  ]);
  const uidsOf = new Map<string, string[]>();
  for (const c of cards ?? []) uidsOf.set(c.holder_id as string, [...(uidsOf.get(c.holder_id as string) ?? []), c.uid as string]);
  const attOf = new Map((att ?? []).map((a) => [a.holder_id as string, a]));
  const stateOf = new Map<string, ClassState>();
  for (const t of taps ?? []) {
    if (stateOf.has(t.student_id as string)) continue;
    stateOf.set(t.student_id as string, { direction: t.direction as "in" | "out", reason: (t.reason as ClassState["reason"]) ?? null, source: t.source as "tap" | "teacher", at: t.tapped_at as string });
  }
  const alertOf = new Map((alerts ?? []).map((a) => [a.student_id as string, a.id as string]));
  let photos: Record<string, string> | undefined;
  if (opts.photos) {
    const signed = await signPhotos(db, (students ?? []).map((s) => s.photo_url as string | null));
    photos = {};
    for (const s of students ?? []) { const url = s.photo_url ? signed.get(s.photo_url as string) : undefined; if (url) photos[s.id as string] = url; }
  }
  return {
    ...base,
    limits: await outLimits(db, school.id),
    class: { id: cls.id as string, name: cls.name as string },
    lesson: lesson ? asLesson(lesson) : null,
    students: (students ?? []).map((s) => {
      const a = attOf.get(s.id as string);
      return {
        id: s.id as string, first: s.first_name as string, initial: ((s.last_name as string) ?? "").trim().slice(0, 1).toUpperCase(), uids: uidsOf.get(s.id as string) ?? [],
        gate: a?.sign_out_at ? "out" : a?.sign_in_at ? "in" : "not_in",
        state: stateOf.get(s.id as string) ?? null, alertId: alertOf.get(s.id as string) ?? null,
      };
    }),
    photos,
  };
}

// ------------------------------------------------------------------ a tap

export type ReaderTapResult =
  | {
      kind: "student"; id: string; first: string; initial: string; photo: string | null; gate: "in" | "out" | "not_in";
      /** in: recorded in. out: recorded out (reason). same: within 60 s of their last tap, nothing recorded. choose_out: in already, ask why they're leaving. */
      action: "in" | "out" | "same" | "choose_out"; reason: OutReason | null;
    }
  | {
      kind: "staff"; name: string; token: string; lesson: ReaderLesson | null; mine: boolean; subjects: { id: string; name: string }[]; classes: { id: string; name: string }[];
      /** The timetable started this lesson on the tap (lesson loop). */
      started?: boolean;
      /** The loop is on: ask how much of the topic was covered when the lesson ends. */
      coverage?: boolean;
      /** The class's last quiz on this subject averaged under 50%: the topic to go over again. */
      revise?: { topic: string; average: number } | null;
    }
  | { kind: "other_class"; first: string; className: string | null }
  | { kind: "no_lesson" }
  | { kind: "unknown" }
  | { kind: "inactive" };

const newMarkId = () => `mark_${randomBytes(12).toString("base64url")}`;

export async function readerTap(
  db: Db, device: Device, input: { uid: string; clientId: string; tappedAt: Date; offline: boolean; outReason?: OutReason | null },
): Promise<ReaderTapResult> {
  const school = device.school;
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
    let lesson = await openLesson(db, device, localDate(now, school.timezone));
    // The lesson loop: the teacher's timetabled lesson here starts on the tap (unless they're already teaching here).
    const loop = await loopOn(db, school.id);
    let started = false;
    let revise: { topic: string; average: number } | null = null;
    if (loop && lesson?.staff_id !== staff.id) {
      const slot = await slotForTeacher(db, { schoolId: school.id, timezone: school.timezone, staffId: staff.id as string, at: now, classId: device.sharedRoom ? null : device.classId, classroomId: device.classroomId ?? null });
      if (slot?.subject_id) {
        const r = await startReaderLesson(db, device, staff.id as string, slot.subject_id, slot.class_id, { slot });
        if (r.ok) {
          lesson = await openLesson(db, device, localDate(now, school.timezone));
          started = true;
          revise = await revisionNote(db, school.id, slot.class_id, slot.subject_id, lesson?.id);
        }
      }
    }
    let aq = db.from("teacher_assignments").select("class_id, subjects(id, name), classes(id, name)").eq("staff_id", staff.id);
    if (!device.sharedRoom) aq = aq.eq("class_id", device.classId!);
    const [{ data: assigned }, { data: all }, { data: allClasses }] = await Promise.all([
      aq,
      db.from("subjects").select("id, name").eq("school_id", school.id).order("name").limit(100),
      device.sharedRoom ? db.from("classes").select("id, name").eq("school_id", school.id).order("name").limit(200) : Promise.resolve({ data: [] }),
    ]);
    const uniq = <T extends { id: string }>(xs: T[]) => xs.filter((x, i) => xs.findIndex((y) => y.id === x.id) === i);
    const mine = uniq((assigned ?? []).flatMap((a) => (a.subjects ? [a.subjects as unknown as { id: string; name: string }] : [])));
    const subjects = [...mine, ...(all ?? []).filter((s) => !mine.some((m) => m.id === s.id))] as { id: string; name: string }[];
    const myClasses = uniq((assigned ?? []).flatMap((a) => (a.classes ? [a.classes as unknown as { id: string; name: string }] : [])));
    const classes = device.sharedRoom ? [...myClasses, ...((allClasses ?? []) as { id: string; name: string }[]).filter((c) => !myClasses.some((m) => m.id === c.id))] : [];
    return {
      kind: "staff", name: staff.name as string, token: signStaffTap(staff.id as string, device.id),
      lesson: lesson ? asLesson(lesson) : null, mine: lesson?.staff_id === staff.id, subjects, classes, started, coverage: loop, revise,
    };
  }

  const { data: st } = await db.from("students").select("id, first_name, last_name, class_id, status, photo_url, classes(name)").eq("id", card.holder_id).maybeSingle();
  if (!st || st.status !== "active") return { kind: "inactive" };
  const lesson = await openLesson(db, device, date);
  const classId = expectedClass(device, lesson);
  if (device.sharedRoom && !classId) return { kind: "no_lesson" };
  if (st.class_id !== classId) {
    // Refused and logged (no names: the child's id and the reader only).
    try {
      await writeAudit({ schoolId: school.id, actorId: null, action: "class_tap.wrong_room", entity: "students", entityId: st.id as string, details: { device_id: device.id, expected_class: classId } });
    } catch (e) { console.error("wrong-room audit", (e as Error).message); }
    return { kind: "other_class", first: st.first_name as string, className: (st.classes as unknown as { name: string } | null)?.name ?? null };
  }

  const { data: last } = await db.from("class_taps").select("direction, source, tapped_at")
    .eq("student_id", st.id).eq("date", date).lte("tapped_at", tappedAt.toISOString()).order("tapped_at", { ascending: false }).limit(1).maybeSingle();
  const decided = tapAction(last ? { direction: last.direction as "in" | "out", source: last.source as "tap" | "teacher", at: last.tapped_at as string } : null, tappedAt, lesson?.started_at ?? null);
  const action: "in" | "out" | "same" | "choose_out" = decided === "choose_out" && input.outReason ? "out" : decided;
  const reason = action === "out" ? input.outReason! : null;

  if (action === "in" || action === "out") {
    const { data: row, error } = await db.from("class_taps").insert({
      school_id: school.id, class_id: classId, student_id: st.id, device_id: device.id, lesson_id: lesson?.id ?? null,
      date, tapped_at: tappedAt.toISOString(), client_id: input.clientId, offline: input.offline,
      direction: action, reason, source: "tap",
    }).select("id").single();
    if (error && error.code !== "23505") throw new Error(`class tap failed: ${error.code}`);
    if (row) {
      const ref = { schoolId: school.id, studentId: st.id as string };
      const tapId = row.id as number;
      if (action === "in") {
        await resolveMissing(db, { ...ref, date, reason: "in_class", deviceId: device.id, userId: null });
        await closeOuting(db, { ...ref, at: tappedAt, by: "tap", tapId });
        await closeSickBayVisit(db, { ...ref, outcome: "back_to_class", at: tappedAt });
      } else if (reason === "sick_bay") {
        await openSickBayVisit(db, { ...ref, classId, from: "tap", tapId, date, at: tappedAt });
      } else if (reason) {
        await openOuting(db, { ...ref, classId, lessonId: lesson?.id ?? null, tapId, reason, date, at: tappedAt });
      }
    }
  }

  const [{ data: att }, photo] = await Promise.all([
    db.from("attendance").select("sign_in_at, sign_out_at").eq("holder_type", "student").eq("holder_id", st.id).eq("date", date).maybeSingle(),
    st.photo_url ? db.storage.from(PHOTO_BUCKET).createSignedUrl(st.photo_url as string, 120).then((r) => r.data?.signedUrl ?? null) : Promise.resolve(null),
  ]);
  return {
    kind: "student", id: st.id as string, first: st.first_name as string, initial: ((st.last_name as string) ?? "").trim().slice(0, 1).toUpperCase(), photo,
    gate: att?.sign_out_at ? "out" : att?.sign_in_at ? "in" : "not_in", action, reason,
  };
}

// ------------------------------------------------------------------ the teacher's marks

/**
 * The teacher marks a child of the class tapping here: "with me" (in class), "sick bay", "excused" or "absent". The
 * mark is credited to the teacher running the lesson. "With me", "sick bay" and "excused" also clear a missing-child
 * alert ("absent" doesn't: a child in school but not in class is still missing).
 */
export async function markStudent(db: Db, device: Device, studentId: string, mark: TeacherMark): Promise<{ ok: true } | { ok: false; error: string }> {
  const school = device.school;
  const now = new Date();
  const date = localDate(now, school.timezone);
  const lesson = await openLesson(db, device, date);
  const classId = expectedClass(device, lesson);
  if (!classId) return { ok: false, error: "Start a lesson here first." };
  const { data: st } = await db.from("students").select("id").eq("id", studentId).eq("school_id", school.id).eq("class_id", classId).eq("status", "active").maybeSingle();
  if (!st) return { ok: false, error: "This child isn't in this class." };
  const { data: row, error } = await db.from("class_taps").insert({
    school_id: school.id, class_id: classId, student_id: studentId, device_id: device.id, lesson_id: lesson?.id ?? null,
    date, tapped_at: now.toISOString(), client_id: newMarkId(), offline: false,
    direction: markDirection(mark), reason: mark, source: "teacher", marked_by: lesson?.staff_id ?? null,
  }).select("id").single();
  if (error) { console.error("teacher mark", error.code); return { ok: false, error: "Couldn't save that. Try again." }; }
  if (mark !== "absent") await resolveMissing(db, { schoolId: school.id, studentId, date, reason: mark, deviceId: device.id, userId: null });
  if (mark === "with_me") {
    await closeOuting(db, { schoolId: school.id, studentId, at: now, by: "teacher", tapId: row.id as number });
    await closeSickBayVisit(db, { schoolId: school.id, studentId, outcome: "back_to_class", at: now });
  } else if (mark === "sick_bay") {
    await openSickBayVisit(db, { schoolId: school.id, studentId, classId, from: "teacher", tapId: row.id as number, date, at: now });
  }
  return { ok: true };
}

// ------------------------------------------------------------------ lessons from the reader

export async function startReaderLesson(
  db: Db, device: Device, staffId: string, subjectId: string, roomClassId?: string | null,
  opts: { slot?: Slot | null; at?: Date } = {},
): Promise<{ ok: true; lesson: ReaderLesson } | { ok: false; error: string }> {
  const school = device.school;
  const now = opts.at ?? new Date();
  const date = localDate(now, school.timezone);
  const classId = device.sharedRoom ? roomClassId ?? null : device.classId;
  if (!classId) return { ok: false, error: "Choose the class." };
  const [{ data: cls }, { data: subject }, { data: staff }] = await Promise.all([
    db.from("classes").select("id, name").eq("id", classId).eq("school_id", school.id).maybeSingle(),
    db.from("subjects").select("id, name").eq("id", subjectId).eq("school_id", school.id).maybeSingle(),
    db.from("staff").select("name").eq("id", staffId).eq("school_id", school.id).maybeSingle(),
  ]);
  if (!cls) return { ok: false, error: "Choose the class." };
  if (!subject || !staff) return { ok: false, error: "Choose a subject." };
  // A teacher has one lesson at a time, a class one teacher, and a shared room one lesson: close what's still open.
  const or = [`staff_id.eq.${staffId}`, `and(class_id.eq.${cls.id},date.eq.${date})`];
  if (device.sharedRoom) or.push(`and(start_device_id.eq.${device.id},date.eq.${date})`);
  const loop = await loopOn(db, school.id);
  const extra = loop
    ? await loopColumns(db, { schoolId: school.id, timezone: school.timezone, staffId, classId: cls.id as string, subjectId: subject.id as string, at: now, slot: opts.slot ?? null, deviceClassroom: device.classroomId ?? null })
    : null;
  const { data: open } = await db.from("lessons").select("id, staff_id, class_id, started_at").eq("school_id", school.id).eq("status", "open").or(or.join(","));
  // The teacher changing the subject of the lesson they started a moment ago here: the same lesson, corrected.
  const fix = loop ? (open ?? []).find((l) => l.staff_id === staffId && l.class_id === cls.id && now.getTime() - new Date(l.started_at as string).getTime() < 5 * 60_000) : undefined;
  for (const l of open ?? []) if (l !== fix) await closeLesson(db, school.id, l.id as string, l.started_at as string, device.id, now);
  const row = { subject_id: subject.id, subject_name: subject.name, ...(extra ?? {}) };
  const { data: made, error } = fix
    ? await db.from("lessons").update(row).eq("id", fix.id).select("id, started_at").single()
    : await db.from("lessons").insert({
        school_id: school.id, staff_id: staffId, class_id: cls.id, class_name: cls.name, date, started_at: now.toISOString(), start_device_id: device.id, ...row,
      }).select("id, started_at").single();
  if (error) return { ok: false, error: "Couldn't start the lesson. Please tap your card again." };
  if (extra) await afterLessonStart(db, { schoolId: school.id, lessonId: made.id as string, staffId, date, slotId: extra.slot_id, classroomId: extra.classroom_id });
  return { ok: true, lesson: { id: made.id as string, subject: subject.name as string, teacher: staff.name as string, startedAt: made.started_at as string } };
}

async function closeLesson(db: Db, schoolId: string, lessonId: string, startedAt: string, deviceId: string | null, now: Date, extra: { coverage?: Coverage | null; coverageNote?: string | null } = {}) {
  const { data: rules } = await db.from("lesson_settings").select("min_minutes, max_minutes").eq("school_id", schoolId).maybeSingle();
  const minutes = minutesBetween(new Date(startedAt), now);
  const flags: string[] = lessonFlags(minutes, { minMinutes: rules?.min_minutes ?? 20, maxMinutes: rules?.max_minutes ?? 90 });
  const loop = await loopOn(db, schoolId);
  const { data: l } = loop ? await db.from("lessons").select("period_minutes, staff_id").eq("id", lessonId).maybeSingle() : { data: null };
  if (l && isShort(minutes, l.period_minutes as number | null)) flags.push("short");
  const cover = loop && extra.coverage ? { coverage: extra.coverage, coverage_note: extra.coverageNote?.replace(/\s+/g, " ").trim().slice(0, 300) || null } : {};
  const { data: closed } = await db.from("lessons").update({ ended_at: now.toISOString(), status: "closed", flags, end_device_id: deviceId, ...cover }).eq("id", lessonId).eq("status", "open").select("id");
  if (loop && closed?.length) await afterLessonEnd(db, { lessonId, staffId: (l?.staff_id as string) ?? "" });
  // Covered fully or partly: the lesson's daily quiz goes to the students who were in class (when the school has it).
  if (loop && closed?.length && (extra.coverage === "full" || extra.coverage === "partial")) await releaseQuiz(db, lessonId, now);
}

/** Lesson notes for parents: off unless the school has class updates; then its setting (optional by default). */
export async function lessonNotesMode(db: Db, schoolId: string): Promise<"off" | "optional" | "required"> {
  if (!(await schoolHas(db, schoolId, "class_updates"))) return "off";
  const { data } = await db.from("alert_settings").select("lesson_notes").eq("school_id", schoolId).maybeSingle();
  const m = data?.lesson_notes as string | undefined;
  return m === "off" || m === "required" ? m : "optional";
}

/** Ends this teacher's lesson here, with their note for parents (one short line for the whole class) when given. */
export async function endReaderLesson(
  db: Db, device: Device, staffId: string, note: string | null = null, o: { coverage?: Coverage | null; coverageNote?: string | null; at?: Date } = {},
): Promise<boolean> {
  const date = localDate(o.at ?? new Date(), device.school.timezone);
  let q = db.from("lessons").select("id, staff_id, started_at").eq("date", date).eq("status", "open");
  q = device.sharedRoom ? q.eq("start_device_id", device.id) : q.eq("class_id", device.classId!);
  const { data: open } = await q;
  const mine = (open ?? []).filter((l) => l.staff_id === staffId);
  for (const l of mine) await closeLesson(db, device.school.id, l.id as string, l.started_at as string, device.id, o.at ?? new Date(), o);
  const body = note?.replace(/\s+/g, " ").trim().slice(0, 200) ?? "";
  if (mine.length && body.length >= 2 && (await lessonNotesMode(db, device.school.id)) !== "off") {
    const l = mine[0]!;
    const { data: lesson } = await db.from("lessons").select("class_id").eq("id", l.id).maybeSingle();
    const { error } = await db.from("lesson_notes").upsert({ lesson_id: l.id, school_id: device.school.id, class_id: lesson?.class_id ?? null, staff_id: staffId, date, body }, { onConflict: "lesson_id" });
    if (error) console.error("lesson note", error.code);
  }
  return mine.length > 0;
}

// ------------------------------------------------------------------ clearing a missing-child alert

/**
 * Closes the child's open alert for the day (found in class, or a teacher marked "with me", "sick bay" or "excused").
 * Parents who were already told get the all-clear. Returns whether an open alert was closed.
 */
export async function resolveMissing(db: Db, o: { schoolId: string; studentId: string; date: string; reason: ClearReason | "in_class"; deviceId: string | null; userId: string | null; alertId?: string; note?: string | null }): Promise<boolean> {
  let q = db.from("missing_alerts").update({
    status: o.reason === "in_class" ? "in_class" : "cleared", clear_reason: o.reason, cleared_at: new Date().toISOString(),
    cleared_by: o.userId, cleared_device: o.deviceId, note: o.note ?? null,
  }).eq("school_id", o.schoolId).eq("student_id", o.studentId).eq("status", "open");
  q = o.alertId ? q.eq("id", o.alertId) : q.eq("date", o.date);
  const { data, error } = await q.select("id, date, parent_told_at").maybeSingle();
  if (error) { console.error("missing alert clear", error.code); return false; }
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
      if (e) console.error("missing all-clear", e.code);
    }
  }
  return true;
}

// ------------------------------------------------------------------ a teacher's tap made while the reader was offline

export type StaffSyncResult = "started" | "ended" | "same" | "ignored";

/**
 * A card the offline reader didn't know, sent once it's back online. A teacher's card starts their timetabled lesson
 * (at the time they tapped) or ends the lesson they're running here; anything else is dropped. Lesson loop only.
 */
export async function syncStaffTap(db: Db, device: Device, input: { uid: string; tappedAt: Date }): Promise<StaffSyncResult> {
  const school = device.school;
  const now = new Date();
  const at = input.tappedAt;
  if (at > now || now.getTime() - at.getTime() > MAX_OFFLINE_MS || localDate(at, school.timezone) !== localDate(now, school.timezone)) return "ignored";
  if (!(await loopOn(db, school.id))) return "ignored";
  const raw = normaliseUid(input.uid);
  if (!raw) return "ignored";
  const uid = await tillCardUid(db, school.id, raw);
  const { data: card } = await db.from("cards").select("holder_type, holder_id, status").eq("school_id", school.id).eq("uid", uid).maybeSingle();
  if (!card || card.status !== "active" || card.holder_type !== "staff") return "ignored";
  const staffId = card.holder_id as string;
  const { data: staff } = await db.from("staff").select("status").eq("id", staffId).maybeSingle();
  if (!staff || staff.status !== "active") return "ignored";

  const date = localDate(at, school.timezone);
  let q = db.from("lessons").select("id, started_at").eq("date", date).eq("status", "open").eq("staff_id", staffId);
  q = device.sharedRoom ? q.eq("start_device_id", device.id) : q.eq("class_id", device.classId!);
  const { data: open } = await q.order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (open) {
    const started = new Date(open.started_at as string).getTime();
    if (Math.abs(started - at.getTime()) < 1000) return "same"; // this tap already started it (a retried send)
    if (started < at.getTime()) return (await endReaderLesson(db, device, staffId, null, { at })) ? "ended" : "ignored";
    return "ignored";
  }
  const slot = await slotForTeacher(db, { schoolId: school.id, timezone: school.timezone, staffId, at, classId: device.sharedRoom ? null : device.classId, classroomId: device.classroomId ?? null });
  if (!slot?.subject_id) return "ignored";
  const r = await startReaderLesson(db, device, staffId, slot.subject_id, slot.class_id, { slot, at });
  return r.ok ? "started" : "ignored";
}

/** Ends one open lesson from the teacher's laptop (lesson mode), with how much of the topic was covered. */
export async function endLessonById(db: Db, o: { schoolId: string; lessonId: string; staffId: string; coverage: Coverage; coverageNote: string | null }): Promise<boolean> {
  const { data: l } = await db.from("lessons").select("id, started_at").eq("id", o.lessonId).eq("school_id", o.schoolId).eq("staff_id", o.staffId).eq("status", "open").maybeSingle();
  if (!l) return false;
  await closeLesson(db, o.schoolId, l.id as string, l.started_at as string, null, new Date(), { coverage: o.coverage, coverageNote: o.coverageNote });
  return true;
}
