/**
 * The teacher portal and the student portal on the server: who teaches what, the week's timetable, lesson history and
 * notes, results and the class report. Read with the service key after the caller's rights are checked.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAdminRole } from "@/lib/auth/roles";
import type { SchoolUser } from "@/lib/auth/session";
import { classReport, type ReportRow, type TeachRights } from "@/lib/assignments";
import { addDays, DAYS, mondayOf } from "@/lib/lesson-loop";
import { myStaffId, slotsOn } from "@/lib/lesson-loop-server";
import { schoolHas } from "@/lib/plans";
import { resourceLinks } from "@/lib/scheme-server";
import { localDate } from "@/lib/time";

type Db = SupabaseClient;

// ------------------------------------------------------------------ who teaches what

export async function teachRights(db: Db, user: SchoolUser): Promise<TeachRights & { staffId: string | null }> {
  const staffId = await myStaffId(db, user);
  if (isAdminRole(user.role)) return { admin: true, ownClasses: new Set(), pairs: new Set(), staffId };
  if (user.role !== "teacher") return { admin: false, ownClasses: new Set(), pairs: new Set(), staffId };
  const [{ data: classes }, { data: ta }] = await Promise.all([
    db.from("classes").select("id").eq("school_id", user.schoolId).eq("class_teacher_id", user.id),
    staffId ? db.from("teacher_assignments").select("class_id, subject_id").eq("school_id", user.schoolId).eq("staff_id", staffId) : Promise.resolve({ data: [] }),
  ]);
  return {
    admin: false, staffId,
    ownClasses: new Set((classes ?? []).map((c) => c.id as string)),
    pairs: new Set(((ta ?? []) as { class_id: string; subject_id: string }[]).map((a) => `${a.class_id}:${a.subject_id}`)),
  };
}

export type MyClass = { id: string; name: string; classTeacher: boolean; subjects: { id: string; name: string }[] | "all"; students: number };

/** The classes a teacher sees (admins: every class), each with the subjects they teach in it. */
export async function myClasses(db: Db, schoolId: string, r: TeachRights): Promise<MyClass[]> {
  const pairClasses = new Set([...r.pairs].map((p) => p.split(":")[0]));
  const ids = r.admin ? null : [...new Set([...r.ownClasses, ...pairClasses])];
  if (ids && !ids.length) return [];
  let q = db.from("classes").select("id, name").eq("school_id", schoolId).order("name");
  if (ids) q = q.in("id", ids);
  const [{ data: classes }, { data: subjects }, { data: counts }] = await Promise.all([
    q,
    db.from("subjects").select("id, name").eq("school_id", schoolId).order("name"),
    db.from("students").select("class_id").eq("school_id", schoolId).eq("status", "active").not("class_id", "is", null).limit(5000),
  ]);
  const subjName = new Map((subjects ?? []).map((s) => [s.id as string, s.name as string]));
  const size = new Map<string, number>();
  for (const c of counts ?? []) size.set(c.class_id as string, (size.get(c.class_id as string) ?? 0) + 1);
  return (classes ?? []).map((c) => {
    const all = r.admin || r.ownClasses.has(c.id as string);
    const mine = [...r.pairs].filter((p) => p.startsWith(`${c.id}:`)).map((p) => p.split(":")[1]);
    return {
      id: c.id as string, name: c.name as string, classTeacher: r.ownClasses.has(c.id as string), students: size.get(c.id as string) ?? 0,
      subjects: all ? "all" : mine.map((id) => ({ id, name: subjName.get(id) ?? "Subject" })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
}

/** The subjects a teacher can set work in for one class. */
export async function subjectsFor(db: Db, schoolId: string, r: TeachRights, classId: string): Promise<{ id: string; name: string }[]> {
  const { data } = await db.from("subjects").select("id, name").eq("school_id", schoolId).order("name");
  const all = (data ?? []) as { id: string; name: string }[];
  if (r.admin || r.ownClasses.has(classId)) return all;
  return all.filter((s) => r.pairs.has(`${classId}:${s.id}`));
}

// ------------------------------------------------------------------ the week's timetable

export type WeekCell = { date: string; day: number; period: string; startsAt: string; endsAt: string; className: string; subject: string; teacher: string | null; room: string | null; classId: string; subjectId: string | null };
export type Week = { monday: string; days: { day: number; name: string; date: string; cells: WeekCell[] }[] };

/** One week of the timetable, for a teacher's own periods (staffId) or a class (classId). Null when the loop is off. */
export async function weekTimetable(db: Db, schoolId: string, o: { staffId?: string | null; classId?: string | null; date: string }): Promise<Week | null> {
  if (!(await schoolHas(db, schoolId, "lesson_loop"))) return null;
  const monday = mondayOf(o.date);
  const { data: periodDays } = await db.from("periods").select("day").eq("school_id", schoolId).eq("kind", "lesson");
  const used = [...new Set((periodDays ?? []).map((p) => p.day as number))].sort();
  const days = DAYS.filter((d) => used.includes(d.day) || d.day <= 5);
  const all = await Promise.all(days.map(async (d) => ({ d, date: addDays(monday, d.day - 1), slots: await slotsOn(db, schoolId, addDays(monday, d.day - 1)) })));
  const mine = (s: { staff_id: string | null; class_id: string }) => (o.staffId ? s.staff_id === o.staffId : s.class_id === o.classId);
  const picked = all.flatMap((x) => x.slots.filter(mine));
  const ids = (k: "class_id" | "subject_id" | "staff_id" | "classroom_id") => [...new Set(picked.map((s) => s[k]).filter((v): v is string => !!v))];
  const none = ["00000000-0000-0000-0000-000000000000"];
  const [{ data: cl }, { data: su }, { data: st }, { data: rm }] = await Promise.all([
    db.from("classes").select("id, name").in("id", ids("class_id").length ? ids("class_id") : none),
    db.from("subjects").select("id, name").in("id", ids("subject_id").length ? ids("subject_id") : none),
    db.from("staff").select("id, name").in("id", ids("staff_id").length ? ids("staff_id") : none),
    db.from("classrooms").select("id, name").in("id", ids("classroom_id").length ? ids("classroom_id") : none),
  ]);
  const name = (rows: { id: string; name: string }[] | null) => new Map((rows ?? []).map((r) => [r.id, r.name]));
  const cN = name(cl), sN = name(su), rN = name(rm);
  const tN = new Map((st ?? []).map((t) => [t.id as string, t.name as string]));
  return {
    monday,
    days: all.map(({ d, date, slots }) => ({
      day: d.day, name: d.name, date,
      cells: slots.filter(mine).map((s) => ({
        date, day: d.day, period: s.period_name, startsAt: s.starts_at.slice(0, 5), endsAt: s.ends_at.slice(0, 5),
        className: cN.get(s.class_id) ?? "Class", subject: s.subject_id ? sN.get(s.subject_id) ?? "Subject" : "Free period",
        teacher: s.staff_id ? tN.get(s.staff_id) ?? null : null, room: s.classroom_id ? rN.get(s.classroom_id) ?? null : null,
        classId: s.class_id, subjectId: s.subject_id,
      })).sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    })),
  };
}

// ------------------------------------------------------------------ lessons taught

export type LessonEntry = {
  id: string; date: string; started_at: string; ended_at: string | null; class_name: string; subject_name: string; class_id: string | null; subject_id: string | null;
  topic: string | null; week_no: number | null; coverage: "full" | "partial" | "none" | null; coverage_note: string | null; minutes: number | null;
};
const LESSON = "id, date, started_at, ended_at, class_name, subject_name, class_id, subject_id, coverage, coverage_note, duration_minutes, scheme_weeks(topic, week_no)";
const lesson = (l: Record<string, unknown>): LessonEntry => {
  const w = l.scheme_weeks as { topic: string; week_no: number } | null;
  return {
    id: l.id as string, date: l.date as string, started_at: l.started_at as string, ended_at: (l.ended_at as string) ?? null,
    class_name: l.class_name as string, subject_name: l.subject_name as string, class_id: (l.class_id as string) ?? null, subject_id: (l.subject_id as string) ?? null,
    topic: w?.topic ?? null, week_no: w?.week_no ?? null, coverage: (l.coverage as LessonEntry["coverage"]) ?? null,
    coverage_note: (l.coverage_note as string) ?? null, minutes: (l.duration_minutes as number) ?? null,
  };
};

/** A teacher's own lessons, newest first (optionally one class). */
export async function lessonHistory(db: Db, schoolId: string, o: { staffId: string | null; classId?: string; limit?: number }): Promise<LessonEntry[]> {
  if (!o.staffId) return [];
  let q = db.from("lessons").select(LESSON).eq("school_id", schoolId).eq("staff_id", o.staffId).order("started_at", { ascending: false }).limit(o.limit ?? 60);
  if (o.classId) q = q.eq("class_id", o.classId);
  const { data } = await q;
  return (data ?? []).map(lesson);
}

/** A class's lessons in its subjects (subjects null: all), newest first. For a class page. */
export async function classLessons(db: Db, schoolId: string, classId: string, subjects: Set<string> | null, limit = 30): Promise<LessonEntry[]> {
  if (subjects && !subjects.size) return [];
  let q = db.from("lessons").select(LESSON).eq("school_id", schoolId).eq("class_id", classId).order("started_at", { ascending: false }).limit(limit);
  if (subjects) q = q.in("subject_id", [...subjects]);
  const { data } = await q;
  return (data ?? []).map(lesson);
}

// ------------------------------------------------------------------ the class report

/** The term today falls in, or the last 90 days. */
export async function reportPeriod(db: Db, schoolId: string, today: string): Promise<{ from: string; to: string; label: string }> {
  const { data } = await db.from("academic_terms").select("name, starts_on, ends_on").eq("school_id", schoolId).lte("starts_on", today).gte("ends_on", today).maybeSingle();
  if (data) return { from: data.starts_on as string, to: today, label: data.name as string };
  return { from: addDays(today, -90), to: today, label: "The last 90 days" };
}

export async function classReportData(db: Db, schoolId: string, classId: string, subjects: Set<string> | null, period: { from: string; to: string }): Promise<{ rows: ReportRow[]; average: Omit<ReportRow, "id" | "name"> }> {
  const { data: st } = await db.from("students").select("id, first_name, last_name").eq("school_id", schoolId).eq("class_id", classId).eq("status", "active").order("first_name").limit(200);
  const students = (st ?? []).map((s) => ({ id: s.id as string, name: `${s.first_name} ${s.last_name}`.trim() }));
  const ids = students.length ? students.map((s) => s.id) : ["00000000-0000-0000-0000-000000000000"];
  const fromTs = `${period.from}T00:00:00Z`, toTs = `${addDays(period.to, 1)}T00:00:00Z`;
  let qz = db.from("quizzes").select("id").eq("school_id", schoolId).eq("class_id", classId).gte("released_at", fromTs).lt("released_at", toTs).limit(500);
  let as = db.from("assignments").select("id, max_mark").eq("school_id", schoolId).eq("class_id", classId).is("removed_at", null).gte("due_at", fromTs).lt("due_at", toTs).limit(500);
  if (subjects) {
    const list = subjects.size ? [...subjects] : ["00000000-0000-0000-0000-000000000000"];
    qz = qz.in("subject_id", list);
    as = as.in("subject_id", list);
  }
  const [{ data: att }, { data: quizzes }, { data: assignments }, portal] = await Promise.all([
    db.from("attendance").select("holder_id, date").eq("school_id", schoolId).eq("holder_type", "student").in("holder_id", ids)
      .gte("date", period.from).lte("date", period.to).not("sign_in_at", "is", null).limit(20000),
    qz, as, schoolHas(db, schoolId, "teacher_portal"),
  ]);
  const present = new Map<string, number>();
  const days = new Set<string>();
  for (const a of att ?? []) { present.set(a.holder_id as string, (present.get(a.holder_id as string) ?? 0) + 1); days.add(a.date as string); }
  const qIds = (quizzes ?? []).map((q) => q.id as string);
  const aList = portal ? ((assignments ?? []) as { id: string; max_mark: number | null }[]) : [];
  const [{ data: tries }, { data: subs }] = await Promise.all([
    qIds.length ? db.from("quiz_attempts").select("student_id, score, total").in("quiz_id", qIds).in("student_id", ids) : Promise.resolve({ data: [] }),
    aList.length ? db.from("assignment_submissions").select("assignment_id, student_id, mark").in("assignment_id", aList.map((a) => a.id)).in("student_id", ids) : Promise.resolve({ data: [] }),
  ]);
  return classReport({
    students, schoolDays: days.size, present,
    quizzes: ((tries ?? []) as { student_id: string; score: number; total: number }[]),
    assignments: aList,
    submissions: ((subs ?? []) as { assignment_id: string; student_id: string; mark: number | string | null }[]).map((s) => ({ ...s, mark: s.mark == null ? null : Number(s.mark) })),
  });
}

// ------------------------------------------------------------------ the student portal

export type PortalStudent = { id: string; schoolId: string; classId: string | null; timezone: string };

/** The student behind a student login, if their school has the student portal. */
export async function portalStudent(db: Db, userId: string): Promise<PortalStudent | null> {
  const { data } = await db.from("students").select("id, school_id, class_id, schools(timezone)").eq("login_id", userId).eq("status", "active").maybeSingle();
  if (!data || !(await schoolHas(db, data.school_id as string, "student_portal"))) return null;
  return {
    id: data.id as string, schoolId: data.school_id as string, classId: (data.class_id as string) ?? null,
    timezone: (data.schools as unknown as { timezone: string } | null)?.timezone ?? "Africa/Lagos",
  };
}

export type StudentLesson = LessonEntry & { objectives: string[]; notes: string | null; resources: { id: string; title: string; href: string | null; kind: "file" | "link" }[] };

/** The class's lessons over the last week, with the notes from the scheme week taught (approved schemes only). */
export async function studentLessons(db: Db, s: PortalStudent, now = new Date()): Promise<StudentLesson[]> {
  if (!s.classId) return [];
  const today = localDate(now, s.timezone);
  const { data } = await db.from("lessons").select(`${LESSON}, scheme_week_id`).eq("school_id", s.schoolId).eq("class_id", s.classId)
    .gte("date", addDays(today, -6)).lte("date", today).order("started_at", { ascending: false }).limit(40);
  const list = data ?? [];
  const weekIds = [...new Set(list.map((l) => l.scheme_week_id as string | null).filter((v): v is string => !!v))];
  const schemeOn = await schoolHas(db, s.schoolId, "scheme_of_work");
  const [{ data: weeks }, { data: res }] = schemeOn && weekIds.length
    ? await Promise.all([
        db.from("scheme_weeks").select("id, objectives, notes, schemes!inner(status)").in("id", weekIds).eq("schemes.status", "approved"),
        db.from("scheme_resources").select("id, week_id, kind, title, url, path").in("week_id", weekIds).order("sort"),
      ])
    : [{ data: [] }, { data: [] }];
  const approved = new Map((weeks ?? []).map((w) => [w.id as string, w]));
  const links = await resourceLinks(db, s.schoolId, (res ?? []).filter((r) => r.path && approved.has(r.week_id as string)).map((r) => r.path as string));
  return list.map((l): StudentLesson => {
    const base = lesson(l);
    const w = approved.get(l.scheme_week_id as string);
    if (!w) return { ...base, topic: null, week_no: null, objectives: [], notes: null, resources: [] };
    return {
      ...base, objectives: (w.objectives as string[]) ?? [], notes: ((w.notes as string) || "").trim() || null,
      resources: (res ?? []).filter((r) => r.week_id === w.id).map((r) => ({
        id: r.id as string, title: r.title as string, kind: r.kind as "file" | "link",
        href: r.kind === "link" ? (r.url as string) : links.get(r.path as string) ?? null,
      })),
    };
  });
}

export type QuizResult = { id: string; subject: string; topic: string | null; date: string; score: number; total: number };
/** The student's marked quizzes, newest first. Empty when the daily quiz is off. */
export async function studentQuizResults(db: Db, s: { id: string; schoolId: string }, limit = 60): Promise<QuizResult[]> {
  if (!(await schoolHas(db, s.schoolId, "daily_quiz"))) return [];
  const { data } = await db.from("quiz_attempts").select("id, score, total, submitted_at, quizzes!inner(subject_name, topic, school_id)")
    .eq("student_id", s.id).eq("quizzes.school_id", s.schoolId).order("submitted_at", { ascending: false }).limit(limit);
  return (data ?? []).map((a) => {
    const q = a.quizzes as unknown as { subject_name: string; topic: string | null };
    return { id: a.id as string, subject: q.subject_name, topic: q.topic, date: a.submitted_at as string, score: a.score as number, total: a.total as number };
  });
}
