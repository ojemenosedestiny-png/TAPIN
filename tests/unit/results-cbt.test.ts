import { describe, expect, it } from "vitest";
import {
  DEFAULT_GRADES, DEFAULT_PARTS, buildCards, cardColumns, gradeFor, gradesSchema, ordinal, parseScore, partKey, partsSchema, positions,
  scaleScore, scoreRowsFromSheet, toSettings, totalOf,
} from "@/lib/results";
import { clock, questionSchema, questionsFromSheet, studentTestState, testSchema, testWhen } from "@/lib/cbt";
import { isStudentTab } from "@/lib/assignments";
import { isChildTab } from "@/lib/parent-portal";

describe("results: settings", () => {
  it("default parts total 100 and pass the schema", () => {
    expect(partsSchema.safeParse(DEFAULT_PARTS).success).toBe(true);
    expect(gradesSchema.safeParse(DEFAULT_GRADES).success).toBe(true);
  });
  it("parts must add up to 100", () => {
    const r = partsSchema.safeParse([{ key: "ca", name: "CA", max: 30 }, { key: "exam", name: "Exam", max: 60 }]);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toContain("add up to 90");
  });
  it("grades must run high to low and end at 0", () => {
    expect(gradesSchema.safeParse([{ min: 40, grade: "P", remark: "" }, { min: 50, grade: "A", remark: "" }]).success).toBe(false);
    expect(gradesSchema.safeParse([{ min: 50, grade: "P", remark: "" }, { min: 10, grade: "F", remark: "" }]).success).toBe(false);
  });
  it("part keys are short and unique", () => {
    const used = new Set<string>();
    expect(partKey("CA 1", used)).toBe("ca_1");
    expect(partKey("CA 1", used)).not.toBe("ca_1");
    expect(partKey("!!!", used)).toBe("part");
  });
  it("a missing or broken row falls back to the defaults", () => {
    expect(toSettings(null).parts).toEqual(DEFAULT_PARTS);
    const s = toSettings({ parts: [{ key: "x", name: "X", max: 5 }], show_position: true, head_title: " " });
    expect(s.parts).toEqual(DEFAULT_PARTS);
    expect(s.showPosition).toBe(true);
    expect(s.headTitle).toBe("Principal");
  });
});

describe("results: scores", () => {
  it("reads typed scores", () => {
    expect(parseScore("", 20)).toEqual({ ok: true, value: null });
    expect(parseScore(" 15.5 ", 20)).toEqual({ ok: true, value: 15.5 });
    expect(parseScore("21", 20).ok).toBe(false);
    expect(parseScore("1.25", 20).ok).toBe(false);
    expect(parseScore("-1", 20).ok).toBe(false);
    expect(parseScore("abc", 20).ok).toBe(false);
  });
  it("totals only the parts given", () => {
    expect(totalOf({ ca1: 15.5, exam: 50 }, DEFAULT_PARTS.map((p, i) => ({ ...p, key: ["ca1", "ca2", "exam"][i] })))).toBe(65.5);
    expect(totalOf({}, DEFAULT_PARTS)).toBeNull();
    expect(totalOf(null, DEFAULT_PARTS)).toBeNull();
  });
  it("grades by the bands", () => {
    expect(gradeFor(70, DEFAULT_GRADES)?.grade).toBe("A");
    expect(gradeFor(69.9, DEFAULT_GRADES)?.grade).toBe("B");
    expect(gradeFor(0, DEFAULT_GRADES)?.grade).toBe("F");
    expect(gradeFor(null, DEFAULT_GRADES)).toBeNull();
  });
  it("ties share a position and the next one skips", () => {
    const p = positions([{ id: "a", average: 80 }, { id: "b", average: 90 }, { id: "c", average: 80 }, { id: "d", average: 70 }, { id: "e", average: null }]);
    expect([p.get("b"), p.get("a"), p.get("c"), p.get("d"), p.get("e")]).toEqual([1, 2, 2, 4, undefined]);
  });
  it("ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st", "111th"]);
  });
  it("scales a test score into a part", () => {
    expect(scaleScore(14, 20, 10)).toBe(7);
    expect(scaleScore(2, 3, 20)).toBe(13.3);
    expect(scaleScore(5, 0, 20)).toBe(0);
    expect(scaleScore(30, 20, 20)).toBe(20);
  });
});

describe("results: cards", () => {
  const parts = [{ key: "ca", name: "CA", max: 40 }, { key: "exam", name: "Exam", max: 60 }];
  const sheets = [{ id: "m", subject: "Mathematics", parts }, { id: "e", subject: "English", parts }];
  const scores = [
    { sheet_id: "m", student_id: "s1", scores: { ca: 30, exam: 50 }, total: 80 },
    { sheet_id: "m", student_id: "s2", scores: { ca: 20, exam: 40 }, total: 60 },
    { sheet_id: "e", student_id: "s1", scores: { ca: 35, exam: 45 }, total: 80 },
    { sheet_id: "e", student_id: "s2", scores: { ca: 40, exam: 60 }, total: 100 },
  ];
  const cards = buildCards({ students: [{ id: "s1" }, { id: "s2" }, { id: "s3" }], sheets, scores, grades: DEFAULT_GRADES });

  it("subjects in name order with class figures", () => {
    const c = cards.get("s1")!;
    expect(c.subjects.map((s) => s.subject)).toEqual(["English", "Mathematics"]);
    expect(c.subjects[1]).toMatchObject({ total: 80, grade: "A", classAverage: 70, highest: 80, lowest: 60 });
  });
  it("totals, averages, positions and class size", () => {
    expect(cards.get("s1")).toMatchObject({ totalScore: 160, average: 80, position: 1, classSize: 2 });
    expect(cards.get("s2")).toMatchObject({ totalScore: 160, average: 80, position: 1 });
    expect(cards.get("s3")).toMatchObject({ subjects: [], average: null, position: null });
  });
  it("columns are every part used", () => {
    expect(cardColumns([{ parts }, { parts: [{ key: "proj", name: "Project", max: 10 }] }]).map((p) => p.key)).toEqual(["ca", "exam", "proj"]);
  });
});

describe("results: Excel scores", () => {
  const parts = [{ key: "ca", name: "CA 1", max: 20 }, { key: "exam", name: "Exam", max: 60 }];
  const students = [{ id: "s1", admission_no: "EM/001" }, { id: "s2", admission_no: "EM/002" }];
  it("matches by admission number and reads each part", () => {
    const r = scoreRowsFromSheet([
      { row: 2, values: { "Admission no.": "em/001", "CA 1": "15", Exam: "" } },
      { row: 3, values: { "Admission no.": "EM/009", "CA 1": "10" } },
      { row: 4, values: { "Admission no.": "EM/002", "CA 1": "25" } },
      { row: 5, values: { "Admission no.": "EM/001", "CA 1": "1" } },
      { row: 6, values: { "Admission no.": "", "CA 1": "1" } },
    ], parts, students);
    expect(r.updates).toEqual([{ studentId: "s1", scores: { ca: 15 } }]);
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0]).toContain("isn't in this class");
    expect(r.errors[1]).toContain("The most is 20");
    expect(r.errors[2]).toContain("appears twice");
  });
});

describe("CBT: questions", () => {
  it("multiple choice drops blank options and maps the answer", () => {
    const q = questionSchema.parse({ kind: "mc", body: "Pick B", options: ["A1", "", "B1", "C1"], answer: 2 });
    expect(q).toEqual({ kind: "mc", body: "Pick B", options: ["A1", "B1", "C1"], answer: 1 });
  });
  it("refuses a blank answer, too few or repeated options", () => {
    expect(questionSchema.safeParse({ kind: "mc", body: "Q?!", options: ["A", "", "B"], answer: 1 }).success).toBe(false);
    expect(questionSchema.safeParse({ kind: "mc", body: "Q?!", options: ["A"], answer: 0 }).success).toBe(false);
    expect(questionSchema.safeParse({ kind: "mc", body: "Q?!", options: ["A", "a"], answer: 0 }).success).toBe(false);
  });
  it("true/false always has True and False", () => {
    expect(questionSchema.parse({ kind: "tf", body: "Sun is a star", options: [], answer: 1 })).toEqual({ kind: "tf", body: "Sun is a star", options: ["True", "False"], answer: 1 });
  });
  it("reads Excel rows", () => {
    const r = questionsFromSheet([
      { row: 2, values: { Question: "3/8 + 2/8?", "Option A": "5/16", "Option B": "5/8", "Option C": "1/8", Answer: "B" } },
      { row: 3, values: { Question: "The sun is a star.", "Option A": "True", "Option B": "False", Answer: "A" } },
      { row: 4, values: { Question: "Water boils at 50C.", Answer: "False" } },
      { row: 5, values: { Question: "No answer here", "Option A": "x", "Option B": "y", Answer: "" } },
      { row: 6, values: { Question: "Bad letter", "Option A": "x", "Option B": "y", Answer: "D" } },
      { row: 7, values: { Question: "" } },
    ]);
    expect(r.questions).toEqual([
      { kind: "mc", body: "3/8 + 2/8?", options: ["5/16", "5/8", "1/8"], answer: 1 },
      { kind: "tf", body: "The sun is a star.", options: ["True", "False"], answer: 0 },
      { kind: "tf", body: "Water boils at 50C.", options: ["True", "False"], answer: 1 },
    ]);
    expect(r.errors).toHaveLength(2);
  });
  it("test form: blank question count means every question", () => {
    const base = { class_id: crypto.randomUUID(), subject_id: crypto.randomUUID(), title: "CA 1", instructions: "", minutes: "30", open_date: "2027-01-10", open_time: "09:00", close_date: "2027-01-10", close_time: "12:00", show_answers: false, counts_toward: "" };
    expect(testSchema.parse({ ...base, question_count: "" })).toMatchObject({ question_count: null, minutes: 30, instructions: null, counts_toward: null });
    expect(testSchema.parse({ ...base, question_count: "20" }).question_count).toBe(20);
    expect(testSchema.safeParse({ ...base, question_count: "0" }).success).toBe(false);
    expect(testSchema.safeParse({ ...base, question_count: "", minutes: "3" }).success).toBe(false);
  });
});

describe("CBT: timing", () => {
  const t = { opens_at: "2027-01-10T08:00:00Z", closes_at: "2027-01-10T11:00:00Z" };
  it("when a test is", () => {
    expect(testWhen(t, new Date("2027-01-10T07:59:00Z"))).toBe("upcoming");
    expect(testWhen(t, new Date("2027-01-10T08:00:00Z"))).toBe("open");
    expect(testWhen(t, new Date("2027-01-10T11:00:00Z"))).toBe("closed");
  });
  it("a student's state", () => {
    const now = new Date("2027-01-10T09:00:00Z");
    expect(studentTestState(t, null, now)).toBe("open");
    expect(studentTestState(t, null, new Date("2027-01-10T12:00:00Z"))).toBe("missed");
    expect(studentTestState(t, { submitted_at: null, deadline: "2027-01-10T09:30:00Z" }, now)).toBe("in_progress");
    expect(studentTestState(t, { submitted_at: null, deadline: "2027-01-10T08:30:00Z" }, now)).toBe("done");
    expect(studentTestState(t, { submitted_at: "2027-01-10T08:40:00Z", deadline: "2027-01-10T09:30:00Z" }, now)).toBe("done");
  });
  it("the clock", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(-5000)).toBe("0:00");
    expect(clock(65_400)).toBe("1:05");
    expect(clock(3_725_000)).toBe("1:02:05");
  });
});

describe("portal tabs", () => {
  it("students have Tests; parents have Results", () => {
    expect(isStudentTab("tests")).toBe(true);
    expect(isChildTab("results")).toBe(true);
  });
});
