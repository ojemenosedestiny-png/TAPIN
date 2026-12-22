/**
 * The Director's report: one school week of teaching, from what the lesson loop, the scheme of work and the daily
 * quiz already save. Pure (no database) so the sums are unit tested; lib/director-report-server.ts gathers the rows.
 * Names of teachers, classes and subjects only: never a child's name.
 */

export type ReportSlot = { date: string; staff_id: string | null; subject_id: string | null; class_id: string };
export type ReportLesson = {
  id: string; date: string; staff_id: string; class_id: string | null; subject_id: string | null; class_name: string; subject_name: string;
  slot_id: string | null; status: string; flags: string[]; coverage: "full" | "partial" | "none" | null; scheme_week_id: string | null;
};
export type ReportMissed = { date: string; staff_id: string | null; class_name: string; subject_name: string; period_name: string; status: "missed" | "late" };
export type ReportQuiz = {
  id: string; staff_id: string | null; class_id: string | null; subject_id: string | null; class_name: string; subject_name: string; topic: string | null;
  recipients: number; attempts: number; average: number | null; needs_revision: boolean; released_at: string;
};
export type ReportSkip = { reason: "no_questions" | "no_scheme"; class_name: string; subject_name: string; date: string };
export type ReportScheme = {
  id: string; class_id: string; subject_id: string; class_name: string; subject_name: string; status: "draft" | "submitted" | "approved";
  weeks: { id: string; week_no: number; topic: string; approved_questions: number }[];
};

export type ReportInput = {
  from: string; to: string;
  parts: { timetable: boolean; scheme: boolean; quiz: boolean };
  staff: Map<string, string>;
  slots: ReportSlot[]; lessons: ReportLesson[]; missed: ReportMissed[];
  quizzes: ReportQuiz[]; skips: ReportSkip[];
  /** This term's schemes, the term week on the report's last day, and each scheme's lessons this term (to see how far it got). */
  schemes: ReportScheme[]; termWeek: number | null; termLessons: Pick<ReportLesson, "scheme_week_id" | "coverage">[];
  approvedBy: Map<string, number>; // staff id → questions they approved this week
};

export type TeacherRow = {
  staffId: string; name: string; timetabled: number; taught: number; unscheduled: number; missed: number; late: number; short: number; noTapOut: number;
  unanswered: number; quizAverage: number | null; approved: number;
};
export type SchemeRow = {
  schemeId: string; className: string; subjectName: string; status: ReportScheme["status"]; reached: number | null; behind: number;
  carried: boolean; nextWeekTopic: string | null; nextWeekQuestions: number | null; written: number;
};
export type QuizRow = { classSubject: string; quizzes: number; average: number | null; took: number; sent: number; revise: string[] };

export type DirectorReport = {
  /** The term week after this one (null outside a term). */
  nextWeek: number | null;
  from: string; to: string; parts: ReportInput["parts"];
  lessons: { timetabled: number; taught: number; unscheduled: number; missed: number; late: number; short: number; noTapOut: number; unanswered: number; covered: { full: number; partial: number; none: number } };
  missedList: ReportMissed[];
  teachers: TeacherRow[];
  schemes: SchemeRow[];
  quizzes: { sent: number; average: number | null; took: number; recipients: number; rows: QuizRow[]; revise: ReportQuiz[]; skips: ReportSkip[]; noQuestionsNextWeek: SchemeRow[] };
};

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const ended = (l: ReportLesson) => l.status !== "open";

export function buildReport(i: ReportInput): DirectorReport {
  const timetabled = i.slots.filter((s) => s.subject_id);
  const done = i.lessons.filter(ended);
  const missed = i.missed.filter((m) => m.status === "missed");
  const late = i.missed.filter((m) => m.status === "late");

  // Teachers: everyone with a timetabled lesson, a lesson, a missed lesson, a quiz or approved questions this week.
  const ids = new Set<string>([
    ...timetabled.flatMap((s) => (s.staff_id ? [s.staff_id] : [])), ...i.lessons.map((l) => l.staff_id),
    ...i.missed.flatMap((m) => (m.staff_id ? [m.staff_id] : [])), ...i.quizzes.flatMap((q) => (q.staff_id ? [q.staff_id] : [])), ...i.approvedBy.keys(),
  ]);
  const teachers: TeacherRow[] = [...ids].map((staffId) => {
    const mine = done.filter((l) => l.staff_id === staffId);
    const quizAvgs = i.quizzes.filter((q) => q.staff_id === staffId && q.average != null).map((q) => q.average!);
    return {
      staffId, name: i.staff.get(staffId) ?? "Former staff",
      timetabled: timetabled.filter((s) => s.staff_id === staffId).length,
      taught: mine.length,
      unscheduled: mine.filter((l) => !l.slot_id).length,
      missed: missed.filter((m) => m.staff_id === staffId).length,
      late: late.filter((m) => m.staff_id === staffId).length,
      short: mine.filter((l) => l.flags.includes("short") || l.flags.includes("too_short")).length,
      noTapOut: mine.filter((l) => l.status === "auto_closed" || l.flags.includes("auto_closed")).length,
      unanswered: mine.filter((l) => l.scheme_week_id && !l.coverage).length,
      quizAverage: avg(quizAvgs),
      approved: i.approvedBy.get(staffId) ?? 0,
    };
  }).sort((a, b) => (b.missed + b.noTapOut + b.short) - (a.missed + a.noTapOut + a.short) || a.name.localeCompare(b.name));

  // Scheme progress: the furthest week covered fully, against the term week.
  const weekOf = new Map(i.schemes.flatMap((s) => s.weeks.map((w) => [w.id, { scheme: s.id, week_no: w.week_no }] as const)));
  const reached = new Map<string, number>();
  const carried = new Set<string>();
  for (const l of i.termLessons) {
    const w = l.scheme_week_id ? weekOf.get(l.scheme_week_id) : undefined;
    if (!w) continue;
    if (l.coverage === "full") reached.set(w.scheme, Math.max(reached.get(w.scheme) ?? 0, w.week_no));
  }
  for (const l of i.lessons) {
    const w = l.scheme_week_id ? weekOf.get(l.scheme_week_id) : undefined;
    if (w && (l.coverage === "partial" || l.coverage === "none") && (reached.get(w.scheme) ?? 0) < w.week_no) carried.add(w.scheme);
  }
  const next = i.termWeek != null ? i.termWeek + 1 : null;
  const schemes: SchemeRow[] = i.schemes.map((s) => {
    const r = reached.get(s.id) ?? null;
    const nw = next != null ? s.weeks.find((w) => w.week_no === next) : undefined;
    return {
      schemeId: s.id, className: s.class_name, subjectName: s.subject_name, status: s.status, reached: r,
      behind: i.termWeek != null ? Math.max(0, i.termWeek - 1 - (r ?? 0)) : 0,
      carried: carried.has(s.id), nextWeekTopic: nw?.topic.trim() ? nw.topic : null, nextWeekQuestions: nw ? nw.approved_questions : null,
      written: s.weeks.filter((w) => w.topic.trim()).length,
    };
  }).sort((a, b) => b.behind - a.behind || a.className.localeCompare(b.className) || a.subjectName.localeCompare(b.subjectName));

  // Quizzes by class and subject.
  const groups = new Map<string, ReportQuiz[]>();
  for (const q of i.quizzes) groups.set(`${q.class_name} · ${q.subject_name}`, [...(groups.get(`${q.class_name} · ${q.subject_name}`) ?? []), q]);
  const rows: QuizRow[] = [...groups].map(([classSubject, qs]) => ({
    classSubject, quizzes: qs.length, average: avg(qs.filter((q) => q.average != null).map((q) => q.average!)),
    took: qs.reduce((a, q) => a + q.attempts, 0), sent: qs.reduce((a, q) => a + q.recipients, 0),
    revise: [...new Set(qs.filter((q) => q.needs_revision).map((q) => q.topic || "A topic"))],
  })).sort((a, b) => (a.average ?? 101) - (b.average ?? 101));

  return {
    from: i.from, to: i.to, parts: i.parts, nextWeek: next,
    lessons: {
      timetabled: timetabled.length,
      taught: done.length,
      unscheduled: done.filter((l) => !l.slot_id).length,
      missed: missed.length, late: late.length,
      short: done.filter((l) => l.flags.includes("short") || l.flags.includes("too_short")).length,
      noTapOut: done.filter((l) => l.status === "auto_closed" || l.flags.includes("auto_closed")).length,
      unanswered: done.filter((l) => l.scheme_week_id && !l.coverage).length,
      covered: { full: done.filter((l) => l.coverage === "full").length, partial: done.filter((l) => l.coverage === "partial").length, none: done.filter((l) => l.coverage === "none").length },
    },
    missedList: [...missed].sort((a, b) => a.date.localeCompare(b.date)),
    teachers, schemes,
    quizzes: {
      sent: i.quizzes.length,
      average: avg(i.quizzes.filter((q) => q.average != null).map((q) => q.average!)),
      took: i.quizzes.reduce((a, q) => a + q.attempts, 0), recipients: i.quizzes.reduce((a, q) => a + q.recipients, 0),
      rows, revise: i.quizzes.filter((q) => q.needs_revision), skips: i.skips,
      noQuestionsNextWeek: schemes.filter((s) => s.nextWeekTopic && s.nextWeekQuestions === 0),
    },
  };
}

/** Monday of the week a date is in, and the Friday after it. */
export function schoolWeek(date: string): { from: string; to: string } {
  const d = new Date(`${date}T12:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  const from = d.toISOString().slice(0, 10);
  d.setUTCDate(d.getUTCDate() + 4);
  return { from, to: d.toISOString().slice(0, 10) };
}

// ------------------------------------------------------------------ the morning briefing's teaching line

export type TeachingDay = { timetabled: number; taught: number; missed: number; noTapOut: number; quizzes: number; average: number | null; revise: number };

/** "Lessons yesterday: 41 of 44 taught, 3 missed, 1 not tapped out; 6 quizzes, average 68%, 2 topics need revision." */
export function teachingLine(t: TeachingDay, since: string, parts: { timetable: boolean; quiz: boolean }): string | null {
  const bits: string[] = [];
  if (parts.timetable && (t.timetabled || t.taught)) {
    bits.push([
      t.timetabled ? `${t.taught} of ${t.timetabled} taught` : `${t.taught} taught`,
      t.missed ? `${t.missed} missed` : null,
      t.noTapOut ? `${t.noTapOut} not tapped out` : null,
    ].filter(Boolean).join(", "));
  }
  if (parts.quiz && t.quizzes) {
    bits.push([
      `${t.quizzes} quiz${t.quizzes === 1 ? "" : "zes"}${t.average != null ? `, average ${Math.round(t.average)}%` : ""}`,
      t.revise ? `${t.revise} topic${t.revise === 1 ? "" : "s"} need${t.revise === 1 ? "s" : ""} revision` : null,
    ].filter(Boolean).join(", "));
  }
  return bits.length ? `Lessons ${since === "yesterday" ? "yesterday" : `on ${since}`}: ${bits.join("; ")}.` : null;
}
