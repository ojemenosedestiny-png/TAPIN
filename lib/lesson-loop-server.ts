/**
 * The lesson loop on the server: the timetable behind a teacher's tap, the lesson's board, and the Realtime "refresh"
 * pings (no content: the board and the teacher's laptop fetch what they show over their own signed-in requests).
 */
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { localDate, localTime } from "@/lib/time";
import { schoolHas } from "@/lib/plans";
import { splitSlides } from "@/lib/scheme";
import { resourceLinks, todaysLesson } from "@/lib/scheme-server";
import {
  clampSlide, nextSlot, periodMinutes, slotForTap, slotsInRoom, zonedInstant,
  type BoardLesson, type BoardPayload, type BoardSlotView, type Slot,
} from "@/lib/lesson-loop";

type Db = SupabaseClient;

/** The staff record a login is linked to, in this school (a teacher's lesson mode). */
export async function myStaffId(db: Db, user: { id: string; schoolId: string }): Promise<string | null> {
  const { data } = await db.from("users").select("staff_id, staff(school_id)").eq("id", user.id).maybeSingle();
  const school = (data?.staff as unknown as { school_id: string } | null)?.school_id;
  return data?.staff_id && school === user.schoolId ? (data.staff_id as string) : null;
}

export async function loopOn(db: Db, schoolId: string): Promise<boolean> {
  return schoolHas(db, schoolId, "lesson_loop");
}

/** Today's timetable for the whole school (the week's own rows, or each class's latest earlier week). */
export async function slotsOn(db: Db, schoolId: string, date: string): Promise<Slot[]> {
  const { data, error } = await db.rpc("slots_on", { p_school: schoolId, p_date: date });
  if (error) { console.error("slots_on", error.code); return []; }
  return (data ?? []) as Slot[];
}

async function homeClassOf(db: Db, classroomId: string | null): Promise<string | null> {
  if (!classroomId) return null;
  const { data } = await db.from("classrooms").select("class_id").eq("id", classroomId).maybeSingle();
  return (data?.class_id as string | null) ?? null;
}

/** The teacher's timetabled slot for a tap at this reader and time, or null. */
export async function slotForTeacher(
  db: Db, o: { schoolId: string; timezone: string; staffId: string; at: Date; classId: string | null; classroomId: string | null },
): Promise<Slot | null> {
  const date = localDate(o.at, o.timezone);
  const slots = await slotsOn(db, o.schoolId, date);
  if (!slots.length) return null;
  return slotForTap(slots, { staffId: o.staffId, localTime: localTime(o.at, o.timezone), classId: o.classId, classroomId: o.classroomId, homeClassId: await homeClassOf(db, o.classroomId) });
}

/** The class's slot for this subject now (whoever teaches it), to tell a scheduled lesson from an unscheduled one. */
export async function slotForClass(db: Db, o: { schoolId: string; timezone: string; at: Date; classId: string; subjectId: string }): Promise<Slot | null> {
  const slots = await slotsOn(db, o.schoolId, localDate(o.at, o.timezone));
  const t = localTime(o.at, o.timezone);
  return slots
    .filter((s) => s.class_id === o.classId && s.subject_id === o.subjectId)
    .find((s) => t >= addMinutes(s.starts_at, -10) && t < s.ends_at.slice(0, 5)) ?? null;
}
const addMinutes = (t: string, n: number) => {
  const m = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) + n;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** The lesson columns the loop adds, for a lesson starting now. */
export async function loopColumns(
  db: Db, o: { schoolId: string; timezone: string; staffId: string; classId: string; subjectId: string; at: Date; slot: Slot | null; deviceClassroom: string | null },
) {
  const slot = o.slot && o.slot.class_id === o.classId && o.slot.subject_id === o.subjectId
    ? o.slot
    : await slotForClass(db, { schoolId: o.schoolId, timezone: o.timezone, at: o.at, classId: o.classId, subjectId: o.subjectId });
  const date = localDate(o.at, o.timezone);
  let classroomId = o.deviceClassroom ?? slot?.classroom_id ?? null;
  if (!classroomId) {
    const { data } = await db.from("classrooms").select("id").eq("school_id", o.schoolId).eq("class_id", o.classId).order("name").limit(1).maybeSingle();
    classroomId = (data?.id as string | undefined) ?? null;
  }
  const today = await todaysLesson(db, o.classId, o.subjectId, date);
  return {
    slot_id: slot?.slot_id ?? null,
    classroom_id: classroomId,
    unscheduled: !slot || slot.staff_id !== o.staffId,
    planned_end: slot ? zonedInstant(date, slot.ends_at, o.timezone).toISOString() : null,
    period_minutes: slot ? periodMinutes(slot.starts_at, slot.ends_at) : null,
    scheme_week_id: today?.week_id ?? null,
  };
}

/** After a lesson starts: a missed slot becomes "late", the room's board shows the lesson, and the pings go out. */
export async function afterLessonStart(db: Db, o: { schoolId: string; lessonId: string; staffId: string; date: string; slotId: string | null; classroomId: string | null }) {
  if (o.slotId) {
    await db.from("missed_lessons").update({ status: "late", lesson_id: o.lessonId }).eq("slot_id", o.slotId).eq("date", o.date).eq("status", "missed");
  }
  if (o.classroomId) {
    const { error } = await db.from("board_state").upsert(
      { classroom_id: o.classroomId, school_id: o.schoolId, lesson_id: o.lessonId, slide: 0, resource_id: null, blank: false, updated_at: new Date().toISOString() },
      { onConflict: "classroom_id" },
    );
    if (error) console.error("board state", error.code);
  }
  await pingLesson(db, { classroomId: o.classroomId, staffId: o.staffId });
}

/** After a lesson ends: its board goes back to the idle view. */
export async function afterLessonEnd(db: Db, o: { lessonId: string; staffId: string }) {
  const { data } = await db.from("board_state").update({ lesson_id: null, slide: 0, resource_id: null, blank: false, updated_at: new Date().toISOString() })
    .eq("lesson_id", o.lessonId).select("classroom_id");
  for (const r of data ?? []) await pingLesson(db, { classroomId: r.classroom_id as string, staffId: null });
  await pingLesson(db, { classroomId: null, staffId: o.staffId });
}

// ------------------------------------------------------------------ Realtime pings

function channelKey(): string {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return `lesson-mode:${k}`;
}
/** The teacher's laptop channel: a keyed hash of their login, so nobody can guess another teacher's. */
export function teacherChannel(userId: string): string {
  return `teacher-${createHmac("sha256", channelKey()).update(userId).digest("base64url").slice(0, 32)}`;
}
export const boardTopic = (channel: string) => `board-${channel}`;

async function send(db: Db, topic: string) {
  const ch = db.channel(topic);
  try {
    await ch.httpSend("refresh", {});
  } catch (e) {
    console.error("realtime ping", (e as Error).message.slice(0, 80));
  } finally {
    await db.removeChannel(ch);
  }
}

/** "Something changed": to the boards in the room and to the teacher's signed-in laptops. Never carries content. */
export async function pingLesson(db: Db, o: { classroomId: string | null; staffId: string | null }) {
  const topics: string[] = [];
  if (o.classroomId) {
    const { data } = await db.from("devices").select("board_channel").eq("classroom_id", o.classroomId).eq("board", true).is("revoked_at", null);
    for (const d of data ?? []) if (d.board_channel) topics.push(boardTopic(d.board_channel as string));
  }
  if (o.staffId) {
    const { data } = await db.from("users").select("id").eq("staff_id", o.staffId);
    for (const u of data ?? []) topics.push(teacherChannel(u.id as string));
  }
  await Promise.all(topics.map((t) => send(db, t)));
}

// ------------------------------------------------------------------ what a lesson shows

type LessonRow = {
  id: string; school_id: string; class_id: string; subject_id: string | null; staff_id: string; class_name: string; subject_name: string;
  started_at: string; planned_end: string | null; unscheduled: boolean | null; date: string; classroom_id: string | null;
};
export const LESSON_COLS = "id, school_id, class_id, subject_id, staff_id, class_name, subject_name, started_at, planned_end, unscheduled, date, classroom_id, status, staff(name)";

/** The lesson's content: the scheme week (or the week carried forward), its slides and resources with short-lived links. */
export async function lessonContent(db: Db, l: LessonRow & { staff?: unknown }): Promise<BoardLesson> {
  const today = l.subject_id ? await todaysLesson(db, l.class_id, l.subject_id, l.date) : null;
  const week = today?.week_id ? today : null;
  const files = week?.resources ?? [];
  const links = await resourceLinks(db, l.school_id, files.flatMap((r) => (r.path ? [r.path] : [])));
  return {
    id: l.id, subject: l.subject_name, className: l.class_name, teacher: (l.staff as { name: string } | null)?.name ?? "",
    startedAt: l.started_at, plannedEnd: l.planned_end, unscheduled: l.unscheduled === true,
    weekNo: week?.lesson_week_no ?? null, carried: week?.carried_forward === true, topic: week?.topic ?? null,
    objectives: week?.objectives ?? [], slides: week ? splitSlides(week.notes ?? "", week.topic ?? "") : [],
    resources: files.map((r) => ({ id: r.id, kind: r.kind, title: r.title, href: r.kind === "link" ? r.url : r.path ? links.get(r.path) ?? null : null, mime: r.mime })),
    draft: !!week && week.status !== "approved",
  };
}

/** Everything a board shows: the running lesson and its state, or the idle view with today's lessons in the room. */
export async function boardPayload(db: Db, device: { school: { id: string; name: string; logo_url: string | null; timezone: string }; classroomId: string; boardChannel: string }): Promise<BoardPayload | null> {
  const school = device.school;
  const now = new Date();
  const date = localDate(now, school.timezone);
  const t = localTime(now, school.timezone);
  const { data: room } = await db.from("classrooms").select("id, name, class_id, classes(name)").eq("id", device.classroomId).eq("school_id", school.id).maybeSingle();
  if (!room) return null;
  const [{ data: state }, slots] = await Promise.all([
    db.from("board_state").select("lesson_id, slide, resource_id, blank").eq("classroom_id", room.id).maybeSingle(),
    slotsOn(db, school.id, date),
  ]);
  const here = slotsInRoom(slots, room.id as string, (room.class_id as string | null) ?? null);
  const [{ data: subjects }, { data: staff }, { data: classes }] = await Promise.all([
    db.from("subjects").select("id, name").eq("school_id", school.id).in("id", here.map((s) => s.subject_id!).concat("00000000-0000-0000-0000-000000000000")),
    db.from("staff").select("id, name").eq("school_id", school.id).in("id", here.flatMap((s) => (s.staff_id ? [s.staff_id] : [])).concat("00000000-0000-0000-0000-000000000000")),
    db.from("classes").select("id, name").eq("school_id", school.id).in("id", here.map((s) => s.class_id).concat("00000000-0000-0000-0000-000000000000")),
  ]);
  const name = (xs: { id: string; name: string }[] | null, id: string | null) => (id ? xs?.find((x) => x.id === id)?.name ?? null : null);

  let lesson: BoardLesson | null = null;
  if (state?.lesson_id) {
    const { data: l } = await db.from("lessons").select(LESSON_COLS).eq("id", state.lesson_id).eq("status", "open").maybeSingle();
    if (l) lesson = await lessonContent(db, l as unknown as LessonRow);
  }

  // The morning cache: each lesson in the room today with its scheme content, so the board can show it offline.
  const today: BoardSlotView[] = [];
  for (const s of here) {
    const tl = await todaysLesson(db, s.class_id, s.subject_id!, date);
    const w = tl?.week_id ? tl : null;
    today.push({
      period: s.period_name, startsAt: s.starts_at.slice(0, 5), endsAt: s.ends_at.slice(0, 5),
      subject: name(subjects as never, s.subject_id) ?? "", className: name(classes as never, s.class_id) ?? "", teacher: name(staff as never, s.staff_id),
      topic: w?.topic ?? null, objectives: w?.objectives ?? [], slides: w ? splitSlides(w.notes ?? "", w.topic ?? "") : [],
    });
  }
  const nxt = nextSlot(here, t);
  const teachersNow = here
    .filter((s) => s.staff_id && t >= addMinutes(s.starts_at, -10) && t < s.ends_at.slice(0, 5))
    .map((s) => ({ id: s.staff_id!, name: name(staff as never, s.staff_id) ?? "" }))
    .filter((x, i, xs) => xs.findIndex((y) => y.id === x.id) === i);

  return {
    school: { name: school.name, logo_url: school.logo_url }, timezone: school.timezone, now: now.toISOString(),
    classroom: { id: room.id as string, name: room.name as string, className: (room.classes as unknown as { name: string } | null)?.name ?? null },
    lesson,
    state: {
      slide: lesson ? clampSlide((state?.slide as number) ?? 0, lesson.slides.length) : 0,
      resourceId: lesson ? ((state?.resource_id as string | null) ?? null) : null,
      blank: lesson ? state?.blank === true : false,
    },
    next: nxt ? { period: nxt.period_name, startsAt: nxt.starts_at.slice(0, 5), subject: name(subjects as never, nxt.subject_id) ?? "", teacher: name(staff as never, nxt.staff_id) } : null,
    today, teachersNow, channel: boardTopic(device.boardChannel),
  };
}
