import { describe, expect, it } from "vitest";
import {
  TF_OPTIONS, bankToShown, cleanAiQuiz, needsRevision, parseCloseTime, percent, questionSchema, quizPrompt, resultView, showQuiz, shownToBank,
  type LayoutItem,
} from "@/lib/quiz";
import { areaForPath, canAccess, ORG_HIDDEN } from "@/lib/auth/roles";
import { FEATURES, FEATURE_PLAN, SCHOOL_FEATURES } from "@/lib/plans";

const bank = new Map([
  ["q1", { id: "q1", kind: "mc" as const, body: "2 + 2?", options: ["3", "4", "5", "22"], answer: 1, explanation: "Two and two make four." }],
  ["q2", { id: "q2", kind: "tf" as const, body: "Lagos is in Nigeria.", options: ["True", "False"], answer: 0, explanation: "It is." }],
]);
const layout: LayoutItem[] = [{ q: "q2", o: [1, 0] }, { q: "q1", o: [3, 1, 0, 2] }];

describe("each student's order", () => {
  it("shows questions and options in the student's order, without the answer", () => {
    const shown = showQuiz(layout, bank);
    expect(shown.map((q) => q.id)).toEqual(["q2", "q1"]);
    expect(shown[0]!.options).toEqual(["False", "True"]);
    expect(shown[1]!.options).toEqual(["22", "4", "3", "5"]);
    expect(shown[1]).not.toHaveProperty("answer");
  });
  it("maps the position picked back to the bank and forth", () => {
    expect(shownToBank(layout[1]!, 1)).toBe(1); // "4", the right one
    expect(shownToBank(layout[1]!, 0)).toBe(3);
    expect(shownToBank(layout[1]!, 7)).toBeNull();
    expect(shownToBank(layout[1]!, null)).toBeNull();
    expect(bankToShown(layout[1]!, 1)).toBe(1);
    expect(bankToShown(layout[0]!, 0)).toBe(1); // "True" was shown second
  });
  it("results show the right answer and the student's pick where they saw them", () => {
    const r = resultView(layout, bank, new Map([["q1", { chosen: 3, correct: false }], ["q2", { chosen: 0, correct: true }]]));
    expect(r[0]).toMatchObject({ id: "q2", chosen: 1, answer: 1, correct: true });
    expect(r[1]).toMatchObject({ id: "q1", chosen: 0, answer: 1, correct: false, explanation: "Two and two make four." });
  });
  it("an unanswered question shows no pick", () => {
    expect(resultView(layout, bank, new Map())[1]).toMatchObject({ chosen: null, correct: false });
  });
});

describe("marks and flags", () => {
  it("percent and needs revision under 50%", () => {
    expect(percent(3, 5)).toBe(60);
    expect(percent(0, 0)).toBe(0);
    expect(needsRevision(49.99)).toBe(true);
    expect(needsRevision(50)).toBe(false);
    expect(needsRevision(null)).toBe(false);
  });
  it("closing time", () => {
    expect(parseCloseTime("21:00")).toBe("21:00");
    expect(parseCloseTime("21:00:00")).toBe("21:00");
    expect(parseCloseTime("25:00")).toBeNull();
    expect(parseCloseTime("9pm")).toBeNull();
  });
});

describe("a question", () => {
  const mc = { kind: "mc", body: " What is  half of 10? ", options: ["5", "2", "10", "20"], answer: "0", explanation: "10 ÷ 2 = 5." };
  it("accepts a good multiple-choice question and tidies spaces", () => {
    const p = questionSchema.safeParse(mc);
    expect(p.success && p.data.body).toBe("What is half of 10?");
  });
  it("needs four different answers", () => {
    expect(questionSchema.safeParse({ ...mc, options: ["5", "2", "", "20"] }).success).toBe(false);
    expect(questionSchema.safeParse({ ...mc, options: ["5", "5", "10", "20"] }).success).toBe(false);
  });
  it("true/false always has True and False", () => {
    const p = questionSchema.safeParse({ kind: "tf", body: "Ice is cold.", options: ["", "", "", ""], answer: 0, explanation: "" });
    expect(p.success && p.data.options).toEqual([...TF_OPTIONS]);
    expect(questionSchema.safeParse({ kind: "tf", body: "Ice is cold.", options: [], answer: 2, explanation: "" }).success).toBe(false);
  });
  it("Claude's drafts that fail the checks are dropped, the rest kept (at most 10)", () => {
    const good = { kind: "mc" as const, question: "Which is a fraction?", options: ["1/2", "2", "3", "4"], answer: 0, explanation: "It has a top and a bottom." };
    const out = cleanAiQuiz({ questions: [good, { ...good, options: ["1/2", "2"] }, { kind: "tf", question: "Half of 4 is 2.", options: [], answer: 0, explanation: "Yes." }, ...Array(12).fill(good)] });
    expect(out).toHaveLength(10);
    expect(out[1]).toMatchObject({ kind: "tf", options: ["True", "False"] });
    expect(cleanAiQuiz(null)).toEqual([]);
  });
  it("the prompt carries the class, topic and notes", () => {
    const p = quizPrompt({ className: "JSS1A", subject: "Maths", topic: "Fractions", objectives: ["add fractions"], notes: "## Halves" });
    expect(p).toContain("Class: JSS1A");
    expect(p).toContain("- add fractions");
    expect(p).toContain("## Halves");
  });
});

describe("who sees quizzes", () => {
  it("admins and teachers; not cashiers, the nurse or parents' roles", () => {
    expect(canAccess("school_admin", "quiz")).toBe(true);
    expect(canAccess("teacher", "quiz")).toBe(true);
    expect(canAccess("cashier", "quiz")).toBe(false);
    expect(canAccess("nurse", "quiz")).toBe(false);
    expect(areaForPath("/quiz/abc")).toBe("quiz");
    expect(ORG_HIDDEN).toContain("quiz");
  });
  it("is a premium, schools-only feature", () => {
    expect(FEATURES).toContain("daily_quiz");
    expect(FEATURE_PLAN.daily_quiz).toBe("premium");
    expect(SCHOOL_FEATURES).toContain("daily_quiz");
  });
});
