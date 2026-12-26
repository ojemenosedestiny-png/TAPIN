/** Server only: a class's week in force, and the Excel template of it. */
import ExcelJS from "exceljs";
import type { createAdminClient } from "@/lib/supabase/admin";
import { cellText, type CellChoice, type SheetLayout, type SheetSubject } from "@/lib/timetable-sheet";

type Db = ReturnType<typeof createAdminClient>;
export type SlotRow = { period_id: string; subject_id: string | null; staff_id: string | null; classroom_id: string | null };

/** The class's rows in force for a week: its own, or its latest earlier week's. */
export async function effectiveRows(db: Db, schoolId: string, classId: string, week: string): Promise<{ week: string | null; rows: SlotRow[] }> {
  const { data: latest } = await db.from("timetable_slots").select("week_start").eq("school_id", schoolId).eq("class_id", classId)
    .lte("week_start", week).order("week_start", { ascending: false }).limit(1).maybeSingle();
  if (!latest) return { week: null, rows: [] };
  const { data } = await db.from("timetable_slots").select("period_id, subject_id, staff_id, classroom_id").eq("class_id", classId).eq("week_start", latest.week_start);
  return { week: latest.week_start as string, rows: (data ?? []) as SlotRow[] };
}

/** What each period holds now: a subject id, "free", or nothing. */
export const currentChoices = (rows: SlotRow[]): Map<string, CellChoice> =>
  new Map(rows.map((r) => [r.period_id, r.subject_id ?? "free"]));

/** The template: the class's week as a grid, a drop-down of the school's subjects in each lesson cell, and a short guide. */
export async function buildTimetableTemplate(o: {
  layout: SheetLayout; current: Map<string, CellChoice>; subjects: SheetSubject[]; className: string; weekLabel: string;
}): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "TapIn";
  const ws = wb.addWorksheet("Timetable", { views: [{ state: "frozen", xSplit: 2, ySplit: 3 }] });
  const list = wb.addWorksheet("Subjects", { state: "hidden" });
  const names = ["Free", ...o.subjects.map((s) => s.name)];
  names.forEach((n, i) => { list.getCell(i + 1, 1).value = n; });

  ws.getCell(1, 1).value = `${o.className} timetable, from the week of ${o.weekLabel}`;
  ws.getCell(1, 1).font = { bold: true, size: 13 };
  ws.getCell(2, 1).value = "Type or pick a subject in each cell. Write Free for a free period; leave a cell empty for no lesson.";
  ws.getCell(2, 1).font = { italic: true, color: { argb: "FF5B6472" } };
  const header = ws.getRow(3);
  ["Period", "Time", ...o.layout.days.map((d) => d.name)].forEach((h, i) => { header.getCell(i + 1).value = h; });
  header.font = { bold: true };
  header.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF8" } }; });

  o.layout.rows.forEach((r, i) => {
    const row = ws.getRow(4 + i);
    row.getCell(1).value = r.name;
    row.getCell(2).value = r.time;
    o.layout.days.forEach((d, j) => {
      const cell = row.getCell(3 + j);
      const p = r.cells[d.day];
      if (!p) { cell.value = "—"; cell.font = { color: { argb: "FF9AA3AF" } }; return; }
      if (p.kind !== "lesson") { cell.value = "Break"; cell.font = { color: { argb: "FF9AA3AF" } }; return; }
      cell.value = cellText(o.current.get(p.id), o.subjects);
      cell.dataValidation = {
        type: "list", allowBlank: true, showErrorMessage: false,
        formulae: [`Subjects!$A$1:$A$${names.length}`],
      };
    });
  });
  ws.getColumn(1).width = 16;
  ws.getColumn(2).width = 13;
  o.layout.days.forEach((_d, j) => { ws.getColumn(3 + j).width = 20; });

  const guide = wb.addWorksheet("How to fill");
  [
    "1. Fill in the Timetable sheet: one subject per cell. Pick from the drop-down or type the subject's name.",
    "2. Write Free for a free period. Leave a cell empty if the class has no lesson then.",
    "3. Don't rename the periods or the days. Cells marked — or Break are ignored.",
    "4. Save the file and upload it on the TapIn Timetable page. You'll see what changes before anything is saved.",
    "Teachers are filled in from who teaches each subject to the class; change one on the Timetable page if needed.",
  ].forEach((t, i) => { guide.getCell(i + 1, 1).value = t; });
  guide.getColumn(1).width = 110;

  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
