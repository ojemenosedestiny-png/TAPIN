import { describe, expect, it } from "vitest";
import { TRANSACTIONAL_TYPES } from "@/lib/alerts";
import { summaryParts, summaryText, summaryVars, type ChurchNumbers } from "@/lib/church-alerts";

const n = (o: Partial<ChurchNumbers> = {}): ChurchNumbers => ({
  day: "2027-01-10", children: 84, families: 52, last_week: 78, first_timers: 4, registered: 3, calls: 5, refused: 1, waiting: 0,
  services: [{ name: "First service", children: 50 }, { name: "Second service", children: 40 }], ...o,
});

describe("the pastor's summary", () => {
  it("says it all in counts", () => {
    expect(summaryText("Grace Chapel", n())).toBe("Grace Chapel, Sunday 10 January: 84 children from 52 families, 6 more than last week. First service: 50, Second service: 40. "
      + "4 families were first-timers. 3 new families registered. Parents were called 5 times. 1 pickup was refused. Every child was collected.");
  });
  it("small numbers read well, and nothing happened is left out", () => {
    expect(summaryParts(n({ children: 1, families: 1, last_week: 3, first_timers: 1, registered: 1, calls: 1, refused: 0, waiting: 1, services: [{ name: "Only", children: 1 }] }))).toEqual({
      attendance: "1 child from 1 family, 2 fewer than last week.",
      rest: "1 family was a first-timer. 1 new family registered. Parents were called once. 1 child was not marked as collected.",
    });
    expect(summaryParts(n({ first_timers: 0, registered: 0, calls: 0, refused: 0 })).rest).toBe("Every child was collected.");
  });
  it("compares only when there is a last week", () => {
    expect(summaryParts(n({ last_week: 0, services: [] })).attendance).toBe("84 children from 52 families.");
    expect(summaryParts(n({ last_week: 84, services: [] })).attendance).toBe("84 children from 52 families, the same as last week.");
  });
  it("fits the template: four filled values, no line breaks or long gaps", () => {
    const v = summaryVars("Grace Chapel", n());
    expect(Object.keys(v)).toEqual(["1", "2", "3", "4"]);
    for (const x of Object.values(v)) expect(x).toMatch(/^\S(?!.*\n)(?!.* {2}).*\S$/);
  });
});

it("a child still waiting is told at once, at night too", () => expect(TRANSACTIONAL_TYPES.has("church_uncollected")).toBe(true));
