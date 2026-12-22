/**
 * Gathers one school's week for the Director's report, and the teaching line of the morning briefing.
 * Service role, always filtered by the school's id; callers check who is asking.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { slotsOn } from "@/lib/lesson-loop-server";
import { termWeek, type Term } from "@/lib/scheme";
import {
  buildReport, type DirectorReport, type ReportLesson, type ReportMissed, type ReportQuiz, type ReportScheme, type ReportSlot, type TeachingDay,
} from "@/lib/director-report";

type Db = SupabaseClient;

const days = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = new Date(`${from}T12:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};

export async function reportParts(db: Db, schoolId: string) {
  const [timetable, scheme, quiz] = await Promise.all([schoolHas(db, schoolId, "lesson_loop"), schoolHas(db, schoolId, "scheme_of_work"), schoolHas(db, schoolId, "daily_quiz")]);
  return { timetable, scheme, quiz };
}

/** The report for the school days from..to (dates in the school's time zone). */
export async function loadDirectorReport(db: Db, schoolId: string, from: string, to: string, timezone: string): Promise<DirectorReport> {
  const parts = await reportParts(db, schoolId);
  const fromTs = new Date(`${from}T00:00:00Z`).getTime() - 14 * 3_600_000; // a little early; released_at is filtered by local date below
  const [slotLists, { data: lessons }, { data: missed }, { data: staff }, { data: quizzes }, { data: skips }, { data: term }] = await Promise.all([
    parts.timetable ? Promise.all(days(from, to).map(async (d) => (await slotsOn(db, schoolId, d)).map((s) => ({ date: d, staff_id: s.staff_id, subject_id: s.subject_id, class_id: s.class_id })))) : Promise.resolve([] as ReportSlot[][]),
    db.from("lessons").select("id, date, staff_id, class_id, subject_id, class_name, subject_name, slot_id, status, flags, coverage, scheme_week_id")
      .eq("school_id", schoolId).gte("date", from).lte("date", to).limit(5000),
    parts.timetable ? db.from("missed_lessons").select("date, staff_id, class_name, subject_name, period_name, status").eq("school_id", schoolId).gte("date", from).lte("date", to).limit(2000) : Promise.resolve({ data: [] }),
    db.from("staff").select("id, name").eq("school_id", schoolId).limit(2000),
    parts.quiz ? db.from("quizzes").select("id, staff_id, class_id, subject_id, class_name, subject_name, topic, recipients, attempts, average, needs_revision, released_at")
      .eq("school_id", schoolId).gte("released_at", new Date(fromTs).toISOString()).limit(3000) : Promise.resolve({ data: [] }),
    parts.quiz ? db.from("quiz_skips").select("reason, recorded_at, lessons(class_name, subject_name, date)").eq("school_id", schoolId).gte("recorded_at", new Date(fromTs).toISOString()).limit(1000) : Promise.resolve({ data: [] }),
    parts.scheme ? db.from("academic_terms").select("id, starts_on, ends_on, break_starts, break_ends").eq("school_id", schoolId).lte("starts_on", to).gte("ends_on", from).order("starts_on", { ascending: false }).limit(1).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const local = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  const inWeek = (iso: string) => { const d = local(iso); return d >= from && d <= to; };

  // Schemes this term, their weeks, and how many approved questions each week has.
  let schemes: ReportScheme[] = [];
  let termLessons: Pick<ReportLesson, "scheme_week_id" | "coverage">[] = [];
  let week: number | null = null;
  if (term) {
    week = termWeek(term as Term, to) ?? termWeek(term as Term, from);
    const { data: rows } = await db.from("schemes").select("id, class_id, subject_id, status, classes(name), subjects(name), scheme_weeks(id, week_no, topic)").eq("school_id", schoolId).eq("term_id", term.id).limit(500);
    const weekIds = (rows ?? []).flatMap((s) => ((s.scheme_weeks ?? []) as { id: string }[]).map((w) => w.id));
    const counts = new Map<string, number>();
    if (parts.quiz && weekIds.length) {
      const { data: qs } = await db.from("quiz_questions").select("week_id").eq("school_id", schoolId).eq("status", "approved").in("week_id", weekIds).limit(20000);
      for (const q of qs ?? []) counts.set(q.week_id as string, (counts.get(q.week_id as string) ?? 0) + 1);
    }
    schemes = (rows ?? []).map((s) => ({
      id: s.id as string, class_id: s.class_id as string, subject_id: s.subject_id as string, status: s.status as ReportScheme["status"],
      class_name: (s.classes as unknown as { name: string } | null)?.name ?? "Class", subject_name: (s.subjects as unknown as { name: string } | null)?.name ?? "Subject",
      weeks: ((s.scheme_weeks ?? []) as { id: string; week_no: number; topic: string }[]).map((w) => ({ ...w, approved_questions: counts.get(w.id) ?? 0 })),
    }));
    if (weekIds.length) {
      const { data: tl } = await db.from("lessons").select("scheme_week_id, coverage").eq("school_id", schoolId).in("scheme_week_id", weekIds).not("coverage", "is", null).lte("date", to).limit(20000);
      termLessons = (tl ?? []) as typeof termLessons;
    }
  }

  // Questions approved this week, by the staff record of whoever approved them.
  const approvedBy = new Map<string, number>();
  if (parts.quiz) {
    const { data: ap } = await db.from("quiz_questions").select("approved_by, approved_at").eq("school_id", schoolId).eq("status", "approved").gte("approved_at", new Date(fromTs).toISOString()).limit(5000);
    const mine = (ap ?? []).filter((a) => a.approved_by && inWeek(a.approved_at as string));
    const users = [...new Set(mine.map((a) => a.approved_by as string))];
    const { data: us } = users.length ? await db.from("users").select("id, staff_id").in("id", users) : { data: [] };
    const staffOf = new Map((us ?? []).map((u) => [u.id as string, u.staff_id as string | null]));
    for (const a of mine) { const s = staffOf.get(a.approved_by as string); if (s) approvedBy.set(s, (approvedBy.get(s) ?? 0) + 1); }
  }

  return buildReport({
    from, to, parts,
    staff: new Map((staff ?? []).map((s) => [s.id as string, s.name as string])),
    slots: slotLists.flat(),
    lessons: ((lessons ?? []) as ReportLesson[]).map((l) => ({ ...l, flags: l.flags ?? [] })),
    missed: (missed ?? []) as ReportMissed[],
    quizzes: ((quizzes ?? []) as ReportQuiz[]).filter((q) => inWeek(q.released_at)).map((q) => ({ ...q, average: q.average == null ? null : Number(q.average) })),
    skips: (skips ?? []).flatMap((s) => {
      const l = s.lessons as unknown as { class_name: string; subject_name: string; date: string } | null;
      return l && l.date >= from && l.date <= to ? [{ reason: s.reason as "no_questions" | "no_scheme", class_name: l.class_name, subject_name: l.subject_name, date: l.date }] : [];
    }),
    schemes, termWeek: week, termLessons, approvedBy,
  });
}

/** Counts for one school day, for the morning briefing. Null when the school has neither the timetable nor quizzes. */
export async function teachingDay(db: Db, schoolId: string, date: string): Promise<{ day: TeachingDay; parts: { timetable: boolean; quiz: boolean } } | null> {
  const parts = await reportParts(db, schoolId);
  if (!parts.timetable && !parts.quiz) return null;
  const [slots, { data: lessons }, { count: missed }, { data: quizzes }] = await Promise.all([
    parts.timetable ? slotsOn(db, schoolId, date) : Promise.resolve([]),
    db.from("lessons").select("id, status, flags").eq("school_id", schoolId).eq("date", date).neq("status", "open").limit(3000),
    parts.timetable ? db.from("missed_lessons").select("id", { count: "exact", head: true }).eq("school_id", schoolId).eq("date", date).eq("status", "missed") : Promise.resolve({ count: 0 }),
    parts.quiz ? db.from("quizzes").select("average, needs_revision, lessons!inner(date)").eq("school_id", schoolId).eq("lessons.date", date).limit(1000) : Promise.resolve({ data: [] }),
  ]);
  const avgs = (quizzes ?? []).filter((q) => q.average != null).map((q) => Number(q.average));
  return {
    parts: { timetable: parts.timetable, quiz: parts.quiz },
    day: {
      timetabled: slots.filter((s) => s.subject_id).length,
      taught: (lessons ?? []).length,
      missed: missed ?? 0,
      noTapOut: (lessons ?? []).filter((l) => l.status === "auto_closed" || ((l.flags as string[] | null) ?? []).includes("auto_closed")).length,
      quizzes: (quizzes ?? []).length,
      average: avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : null,
      revise: (quizzes ?? []).filter((q) => q.needs_revision).length,
    },
  };
}
