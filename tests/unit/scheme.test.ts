import { describe, expect, it } from "vitest";
import {
  cleanLink, parseCsv, parseObjectives, parseSchemeSheet, resourceMime, splitSlides, termWeek, weekStarts, weeksInTerm, type Term,
} from "@/lib/scheme";
import { canEditScheme } from "@/lib/scheme-server";
import { areaForPath, canAccess, canAccessAs } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { BACKUP_TABLES } from "@/lib/backup";

// The same dates as the database test of public.term_week().
const term: Term = { starts_on: "2027-01-04", ends_on: "2027-04-02", break_starts: null, break_ends: null };
const withBreak = (bs: string, be: string): Term => ({ ...term, break_starts: bs, break_ends: be });

describe("term weeks", () => {
  it("counts Monday-to-Sunday weeks from the week the term starts", () => {
    expect(termWeek(term, "2027-01-04")).toBe(1);
    expect(termWeek(term, "2027-01-10")).toBe(1);
    expect(termWeek(term, "2027-01-11")).toBe(2);
    expect(termWeek({ ...term, starts_on: "2027-01-06" }, "2027-01-11")).toBe(2);
  });
  it("has no week outside the term or inside the break", () => {
    expect(termWeek(term, "2027-01-03")).toBeNull();
    expect(termWeek(term, "2027-04-03")).toBeNull();
    expect(termWeek(withBreak("2027-02-15", "2027-02-19"), "2027-02-17")).toBeNull();
    expect(termWeek(withBreak("2027-02-15", "2027-02-19"), "2027-02-20")).toBeNull(); // its weekend
  });
  it("skips a full week of break, but not a part week", () => {
    expect(termWeek(withBreak("2027-02-15", "2027-02-19"), "2027-02-22")).toBe(7);
    expect(termWeek(withBreak("2027-02-22", "2027-02-24"), "2027-02-25")).toBe(8);
  });
  it("knows how long a term is and when each week starts", () => {
    expect(weeksInTerm(term)).toBe(13);
    expect(weeksInTerm(withBreak("2027-02-15", "2027-02-19"))).toBe(12);
    expect(weekStarts(term, 1)).toBe("2027-01-04");
    expect(weekStarts(term, 3)).toBe("2027-01-18");
    expect(weekStarts(withBreak("2027-02-15", "2027-02-19"), 7)).toBe("2027-02-22");
    expect(weekStarts(withBreak("2027-02-22", "2027-02-24"), 8)).toBe("2027-02-25");
    expect(weekStarts(term, 30)).toBeNull();
  });
});

describe("what teachers type", () => {
  it("reads objectives one per line or by semicolons, without bullets", () => {
    expect(parseObjectives("- add fractions\n2. subtract fractions; compare them\n\n")).toEqual(["add fractions", "subtract fractions", "compare them"]);
    expect(parseObjectives(Array.from({ length: 20 }, (_, i) => `o${i}`).join("\n"))).toHaveLength(12);
  });
  it("only keeps safe https links", () => {
    expect(cleanLink("youtube.com/watch?v=abc")).toBe("https://youtube.com/watch?v=abc");
    expect(cleanLink("https://www.bbc.co.uk/bitesize")).toBe("https://www.bbc.co.uk/bitesize");
    expect(cleanLink("http://example.com")).toBeNull();
    expect(cleanLink("javascript:alert(1)")).toBeNull();
    expect(cleanLink("https://user:pw@example.com")).toBeNull();
    expect(cleanLink("not a link")).toBeNull();
  });
  it("accepts only the file types a board can open", () => {
    expect(resourceMime("Slides.PDF")).toBe("application/pdf");
    expect(resourceMime("clip.mp4")).toBe("video/mp4");
    expect(resourceMime("notes.docx")).toBeNull();
    expect(resourceMime("virus.exe")).toBeNull();
  });
  it("turns ## headings into board slides", () => {
    expect(splitSlides("Warm up first\n## Worked example\n1/4 + 2/4\n## Practice\nPage 12", "Fractions")).toEqual([
      { title: "Fractions", body: "Warm up first" },
      { title: "Worked example", body: "1/4 + 2/4" },
      { title: "Practice", body: "Page 12" },
    ]);
    expect(splitSlides("", "Fractions")).toEqual([]);
  });
});

describe("a whole term from a spreadsheet", () => {
  it("reads CSV with quotes, commas and new lines", () => {
    expect(parseCsv('Week,Topic\r\n1,"Fractions, part 1"\n2,"Say ""hi""\nthen go"\n')).toEqual([["Week", "Topic"], ["1", "Fractions, part 1"], ["2", 'Say "hi"\nthen go']]);
  });
  it("reads weeks under the headers and reports bad rows", () => {
    const grid = [["Week", "Topic", "Objectives", "Notes"], ["Week 2", "Decimals", "a; b", ""], ["1", "Fractions", "", "## Intro"], ["", "", "", ""], ["1", "Again", "", ""], ["40", "Too far", "", ""], ["3", "x", "", ""]];
    const r = parseSchemeSheet(grid, 13);
    expect(r.weeks.map((w) => [w.week_no, w.topic])).toEqual([[1, "Fractions"], [2, "Decimals"]]);
    expect(r.weeks[1].objectives).toEqual(["a", "b"]);
    expect(r.problems.map((p) => p.row)).toEqual([5, 6, 7]);
  });
  it("needs Week and Topic headers", () => {
    expect(parseSchemeSheet([["Name", "Thing"]]).problems[0].row).toBe(1);
  });
});

describe("who may change a scheme", () => {
  const C = "c1", S = "s1";
  it("admins and heads of department change every scheme", () => {
    expect(canEditScheme({ approver: true, pairs: new Set(), ownClasses: new Set() }, C, S)).toBe(true);
  });
  it("a teacher changes the classes and subjects they teach, and every subject of their own class", () => {
    expect(canEditScheme({ approver: false, pairs: new Set(["c1:s1"]), ownClasses: new Set() }, C, S)).toBe(true);
    expect(canEditScheme({ approver: false, pairs: new Set(["c1:s1"]), ownClasses: new Set() }, C, "s2")).toBe(false);
    expect(canEditScheme({ approver: false, pairs: new Set(), ownClasses: new Set(["c1"]) }, C, "s2")).toBe(true);
    expect(canEditScheme({ approver: false, pairs: new Set(), ownClasses: new Set() }, C, S)).toBe(false);
  });
  it("only admins and teachers have the page, and only in schools", () => {
    expect(areaForPath("/scheme/abc")).toBe("scheme");
    for (const r of ["director", "school_admin", "teacher"] as const) expect(canAccess(r, "scheme")).toBe(true);
    for (const r of ["nurse", "accountant", "cashier", "transport", "super_admin"] as const) expect(canAccess(r, "scheme")).toBe(false);
    expect(canAccessAs("school_admin", "scheme", "organisation")).toBe(false);
    expect(canAccessAs("teacher", "scheme", "church")).toBe(false);
    expect(navFor("teacher", "school").find((i) => i.area === "scheme")?.feature).toBe("scheme_of_work");
  });
});

describe("backups", () => {
  it("restore terms, schemes and weeks before the lessons that point at them", () => {
    const at = (n: string) => BACKUP_TABLES.findIndex((t) => t.name === n);
    for (const t of ["academic_terms", "schemes", "scheme_weeks", "scheme_resources"]) expect(at(t)).toBeGreaterThan(-1);
    expect(at("academic_terms")).toBeLessThan(at("schemes"));
    expect(at("schemes")).toBeLessThan(at("scheme_weeks"));
    expect(at("scheme_weeks")).toBeLessThan(at("scheme_resources"));
    expect(at("scheme_weeks")).toBeLessThan(at("lessons"));
    expect(at("subjects")).toBeLessThan(at("schemes"));
  });
});
