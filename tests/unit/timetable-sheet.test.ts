import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { matchSubject, readTimetableSheet, resolveCells, sheetLayout, unknownNames, type SheetPeriod } from "@/lib/timetable-sheet";
import { buildTimetableTemplate, currentChoices } from "@/lib/timetable-sheet-server";

// Mon–Fri: Period 1 08:00, Break 08:40, Period 2 09:00. Friday has no Period 2.
const P = (id: string, day: number, name: string, starts: string, ends: string, kind = "lesson"): SheetPeriod =>
  ({ id, day, name, starts_at: `${starts}:00`, ends_at: `${ends}:00`, kind });
const periods: SheetPeriod[] = [1, 2, 3, 4, 5].flatMap((d) => [
  P(`p1-${d}`, d, "Period 1", "08:00", "08:40"),
  P(`br-${d}`, d, "Break", "08:40", "09:00", "break"),
  ...(d < 5 ? [P(`p2-${d}`, d, "Period 2", "09:00", "09:40")] : []),
]);
const subjects = [
  { id: "00000000-0000-4000-8000-0000000000a1", name: "Mathematics" },
  { id: "00000000-0000-4000-8000-0000000000a2", name: "English Language" },
  { id: "00000000-0000-4000-8000-0000000000a3", name: "Basic Science" },
  { id: "00000000-0000-4000-8000-0000000000a4", name: "Basic Technology" },
];
const [MATHS, ENG, SCI] = subjects.map((s) => s.id);
const layout = sheetLayout(periods);

describe("timetable sheet layout", () => {
  it("has one row per period name in the order of the day, and the weekdays as columns", () => {
    expect(layout.days.map((d) => d.name)).toEqual(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
    expect(layout.rows.map((r) => [r.name, r.time])).toEqual([["Period 1", "08:00–08:40"], ["Break", "08:40–09:00"], ["Period 2", "09:00–09:40"]]);
    expect(layout.rows[2]!.cells[5]).toBeNull(); // no Period 2 on Friday
  });
  it("says varies when a period's time differs between days", () => {
    const l = sheetLayout([P("a", 1, "Period 1", "08:00", "08:40"), P("b", 2, "Period 1", "08:10", "08:50")]);
    expect(l.rows[0]!.time).toBe("varies");
  });
});

describe("matching subjects", () => {
  it("ignores case and punctuation, and takes a unique short form", () => {
    expect(matchSubject("mathematics", subjects)?.id).toBe(MATHS);
    expect(matchSubject("English-Language", subjects)?.id).toBe(ENG);
    expect(matchSubject("Maths", subjects)).toBeNull(); // "maths" isn't a prefix of "mathematics"
    expect(matchSubject("Math", subjects)?.id).toBe(MATHS);
    expect(matchSubject("English", subjects)?.id).toBe(ENG);
    expect(matchSubject("Basic", subjects)).toBeNull(); // two subjects start with it
    expect(matchSubject("Art", subjects)).toBeNull();
  });
});

describe("reading a filled-in sheet", () => {
  const grid = [
    ["JSS1A timetable"], [],
    ["Period", "Time", "Mon", "Tue", "Wed", "Thu", "Fri"],
    ["Period 1", "08:00–08:40", "Mathematics", "english language", "Free", "", "Maths Ext"],
    ["Break", "", "Break", "Break", "Lunch", "Break", "Break"],
    ["Period 2", "09:00–09:40", "Basic Science", "Maths Ext", "-", "Mathematics", "English"],
    ["Period 9", "", "Mathematics"],
  ];
  const read = readTimetableSheet(grid, layout, subjects);
  if (typeof read === "string") throw new Error(read);
  const at = (id: string) => read.cells.find((c) => c.period_id === id);

  it("finds the header row by its days and matches periods by name", () => {
    expect(at("p1-1")?.choice).toBe(MATHS);
    expect(at("p1-2")?.choice).toBe(ENG);
    expect(at("p1-3")?.choice).toBe("free");
    expect(at("p1-4")?.choice).toBe(""); // empty: no lesson
    expect(at("p2-3")?.choice).toBe("");
    expect(at("p2-1")?.choice).toBe(SCI);
  });
  it("marks unknown subjects and counts them by name", () => {
    expect(at("p1-5")?.choice).toBeNull();
    expect(unknownNames(read.cells)).toEqual([{ text: "Maths Ext", count: 2 }]);
  });
  it("skips breaks, days without the period and unknown period rows, and says so", () => {
    expect(read.cells.some((c) => c.period_id.startsWith("br-"))).toBe(false);
    expect(read.notes.join(" ")).toMatch(/Period 9/);
    expect(read.notes.join(" ")).toMatch(/1 cell on a day without that period/);
    expect(read.notes.join(" ")).toMatch(/1 cell written in a break/);
  });
  it("applies the choice for an unknown name, or leaves those periods alone", () => {
    expect(resolveCells(read.cells, {}).some((c) => c.period_id === "p1-5")).toBe(false);
    expect(resolveCells(read.cells, { "maths ext": "skip" }).some((c) => c.period_id === "p1-5")).toBe(false);
    const r = resolveCells(read.cells, { "Maths Ext": MATHS! });
    expect(r.find((c) => c.period_id === "p1-5")?.choice).toBe(MATHS);
    expect(r.find((c) => c.period_id === "p2-2")?.choice).toBe(MATHS);
  });
  it("refuses a sheet without the days", () => {
    expect(readTimetableSheet([["Period", "Time"], ["Period 1", "x"]], layout, subjects)).toMatch(/days/);
  });
});

describe("the Excel template", () => {
  it("round-trips: the downloaded sheet reads back as the class's current week", async () => {
    const current = currentChoices([
      { period_id: "p1-1", subject_id: MATHS!, staff_id: null, classroom_id: null },
      { period_id: "p2-1", subject_id: null, staff_id: null, classroom_id: null },
    ]);
    const buf = await buildTimetableTemplate({ layout, current, subjects, className: "JSS1A", weekLabel: "4 January 2027" });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Timetable", "Subjects", "How to fill"]);
    const ws = wb.worksheets[0]!;
    const grid: string[][] = [];
    ws.eachRow({ includeEmpty: true }, (row) => { const cells: string[] = []; row.eachCell({ includeEmpty: true }, (c, col) => { cells[col - 1] = c.text?.trim() ?? ""; }); grid.push(Array.from(cells, (c) => c ?? "")); });
    expect(ws.getCell("C4").dataValidation?.type).toBe("list");
    const read = readTimetableSheet(grid, layout, subjects);
    if (typeof read === "string") throw new Error(read);
    expect(read.notes).toEqual([]);
    expect(read.cells.find((c) => c.period_id === "p1-1")?.choice).toBe(MATHS);
    expect(read.cells.find((c) => c.period_id === "p2-1")?.choice).toBe("free");
    expect(read.cells.find((c) => c.period_id === "p1-2")?.choice).toBe("");
    expect(read.cells).toHaveLength(9); // 5 × Period 1 + 4 × Period 2
  });
});
