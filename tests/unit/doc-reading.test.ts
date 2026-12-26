import { describe, expect, it } from "vitest";
import { aiSchemeSchema, aiTimetableSchema, cleanReadWeeks, lessonsToCells, schemePrompt, timetablePrompt } from "@/lib/doc-reading";
import type { SheetPeriod } from "@/lib/timetable-sheet";

const P = (id: string, day: number, name: string, starts: string, ends: string, kind = "lesson"): SheetPeriod =>
  ({ id, day, name, starts_at: `${starts}:00`, ends_at: `${ends}:00`, kind });
const periods: SheetPeriod[] = [1, 2].flatMap((d) => [
  P(`p1-${d}`, d, "Period 1", "08:00", "08:40"),
  P(`br-${d}`, d, "Break", "08:40", "09:00", "break"),
  P(`p2-${d}`, d, "Period 2", "09:00", "09:40"),
]);
const subjects = [{ id: "s-m", name: "Mathematics" }, { id: "s-e", name: "English Language" }];

describe("timetable reading", () => {
  it("matches lessons to the period on that day starting within 10 minutes", () => {
    const { cells, notes } = lessonsToCells({
      readable: true,
      lessons: [
        { day: "Monday", starts: "08:00", ends: "08:40", subject: "Mathematics" },
        { day: "Mon", starts: "9.05", ends: "09:40", subject: "english" },
        { day: "Tuesday", starts: "08:05", ends: "08:45", subject: "Free" },
        { day: "Tuesday", starts: "09:00", ends: "09:40", subject: "Yoruba" },
      ],
    }, periods, subjects);
    expect(cells.map((c) => [c.period_id, c.choice])).toEqual([["p1-1", "s-m"], ["p2-1", "s-e"], ["p1-2", "free"], ["p2-2", null]]);
    expect(notes).toEqual([]);
  });
  it("never puts a lesson in a break, and says which lessons had no period", () => {
    const { cells, notes } = lessonsToCells({
      readable: true,
      lessons: [
        { day: "Monday", starts: "08:45", ends: "09:00", subject: "Mathematics" }, // break time
        { day: "Wednesday", starts: "08:00", ends: "08:40", subject: "Mathematics" }, // no Wednesday periods
        { day: "Funday", starts: "08:00", ends: "08:40", subject: "Mathematics" }, // not a day: ignored
        { day: "Monday", starts: "8am", ends: "", subject: "Mathematics" }, // unreadable time: ignored
      ],
    }, periods, subjects);
    expect(cells).toEqual([]);
    expect(notes[0]).toMatch(/2 lessons at a time with no period at your school \(Mon 08:45, Wed 08:00\)/);
  });
  it("keeps the first of two lessons read for the same period", () => {
    const { cells, notes } = lessonsToCells({
      readable: true,
      lessons: [
        { day: "Monday", starts: "08:00", ends: "08:40", subject: "Mathematics" },
        { day: "Monday", starts: "08:02", ends: "08:40", subject: "English Language" },
      ],
    }, periods, subjects);
    expect(cells.map((c) => c.choice)).toEqual(["s-m"]);
    expect(notes[0]).toMatch(/read twice/);
  });
  it("tells Claude the class, the subjects and the period times", () => {
    const p = timetablePrompt({ className: "JSS1A", subjects: ["Mathematics"], periods });
    expect(p).toMatch(/only JSS1A's/);
    expect(p).toMatch(/Mathematics/);
    expect(p).toMatch(/08:00–08:40, 09:00–09:40/);
    expect(p).not.toMatch(/08:40–09:00/); // breaks aren't lesson times
  });
});

describe("scheme reading", () => {
  it("keeps weeks of the term with a topic, trimmed to the scheme's limits", () => {
    const { weeks, notes } = cleanReadWeeks({
      readable: true,
      weeks: [
        { week: 2, topic: "  Fractions:   adding ", objectives: ["Add fractions", " ", ...Array.from({ length: 14 }, (_, i) => `o${i}`)], notes: "Use counters" },
        { week: 1, topic: "Whole numbers", objectives: [], notes: "" },
        { week: 2, topic: "Again", objectives: [], notes: "" },
        { week: 13, topic: "Beyond the term", objectives: [], notes: "" },
        { week: 3, topic: "", objectives: [], notes: "Revision" },
        { week: 0, topic: "Week zero", objectives: [], notes: "" },
      ],
    }, 12);
    expect(weeks.map((w) => [w.week_no, w.topic])).toEqual([[1, "Whole numbers"], [2, "Fractions: adding"]]);
    expect(weeks[1]!.objectives).toHaveLength(12);
    expect(weeks[1]!.objectives[0]).toBe("Add fractions");
    expect(notes.join(" ")).toMatch(/2 weeks outside weeks 1–12/);
    expect(notes.join(" ")).toMatch(/1 repeated week number was left out/);
  });
  it("tells Claude the subject, class, term and its length", () => {
    expect(schemePrompt({ className: "JSS1A", subjectName: "Mathematics", termName: "First term", maxWeek: 12 })).toMatch(/Mathematics, JSS1A, First term[\s\S]*12 weeks/);
  });
});

describe("the shapes Claude must answer in", () => {
  it("accept a well-formed answer and refuse a broken one", () => {
    expect(aiTimetableSchema.safeParse({ readable: true, lessons: [{ day: "Monday", starts: "08:00", ends: "08:40", subject: "Maths" }] }).success).toBe(true);
    expect(aiTimetableSchema.safeParse({ readable: true }).success).toBe(false);
    expect(aiSchemeSchema.safeParse({ readable: true, weeks: [{ week: 1.5, topic: "x", objectives: [], notes: "" }] }).success).toBe(false);
  });
});
