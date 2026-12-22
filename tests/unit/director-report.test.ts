import { describe, expect, it } from "vitest";
import { buildReport, schoolWeek, teachingLine, type ReportInput, type ReportLesson } from "@/lib/director-report";
import { briefingText, type BriefingNumbers } from "@/lib/briefing";
import { areaForPath, canAccess } from "@/lib/auth/roles";

const lesson = (o: Partial<ReportLesson>): ReportLesson => ({
  id: Math.random().toString(36), date: "2027-01-18", staff_id: "ada", class_id: "c1", subject_id: "m", class_name: "JSS1", subject_name: "Maths",
  slot_id: "s", status: "closed", flags: [], coverage: "full", scheme_week_id: null, ...o,
});
const base = (o: Partial<ReportInput> = {}): ReportInput => ({
  from: "2027-01-18", to: "2027-01-22", parts: { timetable: true, scheme: true, quiz: true },
  staff: new Map([["ada", "Ada Obi"], ["bayo", "Bayo Ade"]]),
  slots: [], lessons: [], missed: [], quizzes: [], skips: [], schemes: [], termWeek: null, termLessons: [], approvedBy: new Map(), ...o,
});

describe("the week's lessons", () => {
  it("counts timetabled, taught, unscheduled, missed, short and not tapped out", () => {
    const r = buildReport(base({
      slots: [
        { date: "2027-01-18", staff_id: "ada", subject_id: "m", class_id: "c1" }, { date: "2027-01-18", staff_id: "ada", subject_id: "m", class_id: "c1" },
        { date: "2027-01-19", staff_id: "bayo", subject_id: "e", class_id: "c1" }, { date: "2027-01-19", staff_id: null, subject_id: null, class_id: "c1" },
      ],
      lessons: [lesson({}), lesson({ flags: ["short"] }), lesson({ slot_id: null, status: "auto_closed", flags: ["auto_closed"], coverage: null, scheme_week_id: "w" }), lesson({ status: "open" })],
      missed: [{ date: "2027-01-19", staff_id: "bayo", class_name: "JSS1", subject_name: "English", period_name: "P1", status: "missed" },
        { date: "2027-01-20", staff_id: "ada", class_name: "JSS1", subject_name: "Maths", period_name: "P2", status: "late" }],
    }));
    expect(r.lessons).toMatchObject({ timetabled: 3, taught: 3, unscheduled: 1, missed: 1, late: 1, short: 1, noTapOut: 1, unanswered: 1 });
    const bayo = r.teachers.find((t) => t.name === "Bayo Ade")!;
    expect(bayo).toMatchObject({ timetabled: 1, taught: 0, missed: 1 });
    expect(r.teachers.find((t) => t.name === "Ada Obi")).toMatchObject({ timetabled: 2, taught: 3, unscheduled: 1, short: 1, noTapOut: 1, late: 1 });
    expect(r.missedList).toHaveLength(1);
  });
});

describe("scheme progress", () => {
  const scheme = { id: "sc", class_id: "c1", subject_id: "m", class_name: "JSS1", subject_name: "Maths", status: "approved" as const,
    weeks: [1, 2, 3, 4, 5].map((n) => ({ id: `w${n}`, week_no: n, topic: n < 5 ? `Topic ${n}` : "", approved_questions: n === 4 ? 0 : 6 })) };
  it("finds the furthest week covered fully and how far behind the term it is", () => {
    const r = buildReport(base({ schemes: [scheme], termWeek: 3, termLessons: [{ scheme_week_id: "w1", coverage: "full" }, { scheme_week_id: "w2", coverage: "partial" }],
      lessons: [lesson({ scheme_week_id: "w2", coverage: "partial" })] }));
    expect(r.schemes[0]).toMatchObject({ reached: 1, behind: 1, carried: true, written: 4, nextWeekTopic: "Topic 4", nextWeekQuestions: 0 });
    expect(r.quizzes.noQuestionsNextWeek).toHaveLength(1);
  });
  it("on track when last week's topic is done", () => {
    const r = buildReport(base({ schemes: [scheme], termWeek: 3, termLessons: [{ scheme_week_id: "w2", coverage: "full" }] }));
    expect(r.schemes[0]).toMatchObject({ reached: 2, behind: 0, carried: false });
  });
  it("a blank topic next week counts as no topic", () => {
    const r = buildReport(base({ schemes: [scheme], termWeek: 4 }));
    expect(r.nextWeek).toBe(5);
    expect(r.schemes[0]).toMatchObject({ nextWeekTopic: null });
    expect(r.quizzes.noQuestionsNextWeek).toHaveLength(0);
  });
});

describe("quizzes", () => {
  it("averages by class and subject, lowest first, with topics to revise", () => {
    const q = (o: object) => ({ id: "q", staff_id: "ada", class_id: "c1", subject_id: "m", class_name: "JSS1", subject_name: "Maths", topic: "Fractions", recipients: 10, attempts: 8, average: 40, needs_revision: true, released_at: "2027-01-18T10:00:00Z", ...o });
    const r = buildReport(base({ quizzes: [q({}), q({ average: 60, needs_revision: false, topic: "Decimals" }), q({ average: 50 }), q({ class_name: "JSS2", average: 90, needs_revision: false })] }));
    expect(r.quizzes).toMatchObject({ sent: 4, took: 32, recipients: 40 });
    expect(r.quizzes.average).toBe(60);
    expect(r.quizzes.rows[0]).toMatchObject({ classSubject: "JSS1 · Maths", average: 50, revise: ["Fractions"] });
    expect(r.teachers[0]!.quizAverage).toBe(60);
  });
});

describe("helpers", () => {
  it("a school week runs Monday to Friday", () => {
    expect(schoolWeek("2027-01-20")).toEqual({ from: "2027-01-18", to: "2027-01-22" });
    expect(schoolWeek("2027-01-24")).toEqual({ from: "2027-01-18", to: "2027-01-22" }); // Sunday
    expect(schoolWeek("2027-01-18")).toEqual({ from: "2027-01-18", to: "2027-01-22" });
  });
  it("only the Director and school admins open it", () => {
    expect(canAccess("director", "director-report")).toBe(true);
    expect(canAccess("school_admin", "director-report")).toBe(true);
    expect(canAccess("teacher", "director-report")).toBe(false);
    expect(canAccess("accountant", "director-report")).toBe(false);
    // /director is the Director's sign-in page; the report lives at /director-report.
    expect(areaForPath("/director")).toBeNull();
    expect(areaForPath("/director-report")).toBe("director-report");
  });
});

describe("the briefing's teaching line", () => {
  const day = { timetabled: 44, taught: 41, missed: 3, noTapOut: 1, quizzes: 6, average: 67.6, revise: 2 };
  it("says what was taught and how the quizzes went", () => {
    expect(teachingLine(day, "yesterday", { timetable: true, quiz: true })).toBe("Lessons yesterday: 41 of 44 taught, 3 missed, 1 not tapped out; 6 quizzes, average 68%, 2 topics need revision.");
    expect(teachingLine({ ...day, quizzes: 1, revise: 1 }, "Friday", { timetable: false, quiz: true })).toBe("Lessons on Friday: 1 quiz, average 68%, 1 topic needs revision.");
  });
  it("says nothing when there's nothing to say", () => {
    expect(teachingLine({ timetabled: 0, taught: 0, missed: 0, noTapOut: 0, quizzes: 0, average: null, revise: 0 }, "yesterday", { timetable: true, quiz: true })).toBeNull();
  });
  it("goes into the briefing after the alerts", () => {
    const n: BriefingNumbers = { today: "2027-01-19", since: "2027-01-18", attendance: { students: 10, in: 10, late: 0, excused: 0, staff: 0, staff_in: 0, staff_late: 0 },
      issues: { missing: 0, missing_open: 0, kinds: {} }, money: { fees_online: 0, fees_office: 0, fees_owing: 0, sales: 0, sales_count: 0, topups: 0 }, waiting: { notes: 0, payouts: 0, calls: 0 } };
    const parts = { missing: false, fees: false, wallet: false, notes: false, chase: false };
    const text = briefingText("Emerald", n, parts, "Lessons yesterday: 5 of 5 taught.");
    expect(text.split("\n").slice(-2)).toEqual(["Since yesterday: no alerts.", "Lessons yesterday: 5 of 5 taught."]);
    expect(briefingText("Emerald", n, parts)).not.toContain("Lessons");
  });
});
